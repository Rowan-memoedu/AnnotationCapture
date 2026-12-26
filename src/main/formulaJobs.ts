import { randomUUID } from "node:crypto";
import {
    type FormulaDisplayPart,
    type FormulaResult,
    formulaTextParts,
    type OutputFormat,
    outputFormats,
    type PixelRect,
    usesMathAcademyFormat,
} from "../../lib/annotation";
import type { ArchiveStore } from "./annotationArchive";
import {
    type FormulaProvider,
    type Recognition,
    unwrapLatex,
} from "./formulaProvider";
import { mathAcademyOutput, mathAcademyResults } from "./mathAcademy";
import type { ResultClipboard } from "./resultClipboard";
import {
    calculateWhiteboardResult,
    warmWhiteboardCalculator,
} from "./whiteboardCalculator";

export type PreparedFormula = {
    startedAt: number;
    response: Promise<Recognition>;
    requestMs?: number;
    cancel: () => void;
};

function calculatorOutput(format: OutputFormat) {
    return (
        format === "calculator" ||
        format === "calculatorCas" ||
        format === "calculatorDecimal"
    );
}

function displayPart(
    result: Pick<FormulaResult, "outputFormat" | "detectedType">,
    text: string,
): FormulaDisplayPart {
    const format = result.outputFormat ?? "latex";
    const math =
        format === "latex" ||
        format === "inlineMath" ||
        format === "markdown" ||
        format === "mathAcademy" ||
        format === "calculatorCas" ||
        result.detectedType === "formula" ||
        (calculatorOutput(format) && /\\[a-zA-Z]/.test(text));
    return math ? { text, latex: unwrapLatex(text) } : { text };
}

function numericDisplay(text: string) {
    return /^[+-]?\d+(?:\.\d+)?(?: ± [+-]?\d+(?:\.\d+)?)?$/.test(text);
}

async function applyRecognition(
    result: Pick<
        FormulaResult,
        | "latex"
        | "displayParts"
        | "recognizedLatex"
        | "detectedType"
        | "model"
        | "status"
        | "message"
        | "outputIssue"
        | "outputFormat"
        | "academyStudy"
    >,
    recognized: Recognition,
    decimalPlaces?: number,
) {
    const format = result.outputFormat ?? "latex";
    const separator = format === "markdown" ? "\n\n,\n\n" : ", ";
    result.latex = recognized.formulas?.join(separator) ?? recognized.latex;
    result.recognizedLatex = recognized.latex;
    result.detectedType = recognized.detectedType;
    result.model = recognized.model;
    result.displayParts =
        recognized.sourceFormulas?.map((text) => ({
            text,
            latex: text,
        })) ??
        (recognized.formulas ?? [recognized.latex]).map((text) =>
            displayPart(result, text),
        );
    if (calculatorOutput(format)) {
        const academy = usesMathAcademyFormat(result);
        const formulas =
            format === "calculatorDecimal" && recognized.calculatorParts
                ? recognized.calculatorParts
                : recognized.calculatorSupported === false
                  ? undefined
                  : (recognized.formulas ?? [recognized.latex]);
        if (!formulas) {
            result.status = "review";
            result.message = "已识别原式，但计算器暂不支持这种写法";
            if (academy) result.outputIssue = result.message;
            return false;
        }
        async function calculate(formula: string | null) {
            if (formula === null) throw Error("暂不支持这种公式写法");
            const { text, latex } = await calculateWhiteboardResult(
                formula,
                format !== "calculator",
                decimalPlaces,
            );
            if (academy && !latex) throw Error("公式格式不兼容");
            const output = academy && latex ? mathAcademyOutput(latex) : text;
            return {
                text: output,
                latex: numericDisplay(output)
                    ? undefined
                    : academy
                      ? output
                      : latex,
            };
        }
        try {
            const parts =
                format === "calculatorDecimal"
                    ? await Promise.allSettled(formulas.map(calculate))
                    : (await Promise.all(formulas.map(calculate))).map(
                          (value) => ({
                              status: "fulfilled" as const,
                              value,
                          }),
                      );
            const failed = parts.flatMap((part, index) =>
                part.status === "rejected" ? [index] : [],
            );
            if (failed.length < parts.length) {
                const originals = result.displayParts;
                result.displayParts = parts.map((part, index) =>
                    part.status === "fulfilled" ? part.value : originals[index],
                );
                result.latex = result.displayParts
                    .map(({ text }) => text)
                    .join(separator);
            }
            if (failed.length) {
                const first = parts[failed[0]];
                if (
                    failed.length === parts.length &&
                    first.status === "rejected"
                )
                    throw first.reason;
                throw Error(
                    `第 ${failed.map((index) => index + 1).join("、")} 条未能计算，已保留原式和可计算结果`,
                );
            }
        } catch (error) {
            result.status = "review";
            result.message =
                error instanceof Error ? error.message : "计算未完成";
            if (academy) result.outputIssue = result.message;
            return false;
        }
    } else if (usesMathAcademyFormat(result)) {
        try {
            const { parts, text } = mathAcademyResults(
                recognized.formulas ?? [recognized.latex],
            );
            result.latex = text;
            result.displayParts = parts.map((text) => ({
                text,
                latex: text,
            }));
        } catch (error) {
            result.status = "review";
            result.outputIssue =
                error instanceof Error ? error.message : "公式格式不兼容";
            result.message = result.outputIssue;
            return false;
        }
    }
    return true;
}

export class FormulaJobs {
    readonly jobs = new Map<string, FormulaResult>();
    private running = new Map<string, Promise<FormulaResult>>();
    constructor(
        private archives: ArchiveStore,
        private provider: () => FormulaProvider | null,
        private clipboard: ResultClipboard,
        private changed: () => void,
        private decimalPlaces = () => 3,
    ) {}

    async create(
        archiveId: string,
        png: string,
        rect: PixelRect,
        outputFormat: OutputFormat = "latex",
        decimalPlaces?: number,
        academyStudy = false,
    ) {
        if (!outputFormats.includes(outputFormat))
            throw new Error("识别输出格式无效");
        if (
            decimalPlaces !== undefined &&
            (!Number.isInteger(decimalPlaces) ||
                decimalPlaces < 0 ||
                decimalPlaces > 14)
        )
            throw new Error("小数位数须为 0 到 14");
        const id = randomUUID();
        const archive = this.archives.records.get(archiveId);
        if (
            !archive ||
            ![rect.x, rect.y, rect.width, rect.height].every(
                Number.isInteger,
            ) ||
            rect.x < 0 ||
            rect.y < 0 ||
            rect.width < 2 ||
            rect.height < 2 ||
            rect.x + rect.width > archive.rect.width ||
            rect.y + rect.height > archive.rect.height
        )
            throw new Error("公式选区超出截图");
        const path = await this.archives.formula(archiveId, id, png);
        const result: FormulaResult = {
            id,
            archiveId,
            path,
            rect,
            outputFormat,
            academyStudy,
            decimalPlaces:
                outputFormat === "calculatorDecimal"
                    ? decimalPlaces
                    : undefined,
            status: "unconfigured",
            latex: "",
            message: "请先使用邀请码登录；截图与公式图已保存",
        };
        this.jobs.set(id, result);
        await this.archives.saveResult(result);
        this.changed();
        return result;
    }

    prepare(png: string, format: OutputFormat): PreparedFormula | undefined {
        if (!outputFormats.includes(format)) throw Error("识别输出格式无效");
        const provider = this.provider();
        return provider ? this.request(provider, png, format) : undefined;
    }

    private request(
        provider: FormulaProvider,
        png: string,
        format: OutputFormat,
        signal?: AbortSignal,
    ): PreparedFormula {
        const startedAt = Date.now();
        const useCalculator = calculatorOutput(format);
        const multiple =
            useCalculator ||
            format === "mathAcademy" ||
            format === "latex" ||
            format === "markdown" ||
            format === "inlineMath";
        if (useCalculator) void warmWhiteboardCalculator().catch(() => {});
        const controller = new AbortController();
        const requestStart = performance.now();
        const response = provider
            .recognize(
                png,
                AbortSignal.any([
                    controller.signal,
                    AbortSignal.timeout(60000),
                    ...(signal ? [signal] : []),
                ]),
                useCalculator
                    ? "calculator"
                    : format === "mathAcademy"
                      ? "latex"
                      : format,
                undefined,
                multiple,
            )
            .finally(() => {
                prepared.requestMs = Math.round(
                    performance.now() - requestStart,
                );
            });
        const prepared: PreparedFormula = {
            startedAt,
            response,
            cancel: () => controller.abort(),
        };
        // The request can finish before the capture archive is available.
        void response.catch(() => {});
        return prepared;
    }

    async readForFill(
        png: string,
        format: OutputFormat,
        signal: AbortSignal,
        decimalPlaces?: number,
    ) {
        const provider = this.provider();
        if (!provider) throw Error("请先使用邀请码登录");
        const recognized = await this.request(provider, png, format, signal)
            .response;
        signal.throwIfAborted();
        const output: Parameters<typeof applyRecognition>[0] = {
            latex: "",
            status: "recognizing",
            message: "",
            outputFormat: format,
            academyStudy: true,
        };
        if (!(await applyRecognition(output, recognized, decimalPlaces)))
            throw Error(output.outputIssue ?? output.message);
        signal.throwIfAborted();
        return { latex: output.latex, displayParts: output.displayParts };
    }

    async run(id: string, png?: string, prepared?: PreparedFormula) {
        const result = this.get(id);
        if (this.running.has(id)) return result;
        const attempt = this.recognize(result, png, prepared);
        this.running.set(id, attempt);
        try {
            return await attempt;
        } finally {
            this.running.delete(id);
        }
    }

    async captureResult(id: string) {
        const result = (await this.running.get(id)) ?? this.get(id);
        return result.status === "copied" || result.status === "review"
            ? { latex: result.latex, displayParts: result.displayParts }
            : null;
    }

    private async recognize(
        result: FormulaResult,
        png?: string,
        prepared?: PreparedFormula,
    ) {
        result.status = "recognizing";
        result.outputIssue = undefined;
        result.message = "正在识别选定批注…";
        this.changed();
        const start = prepared?.startedAt ?? Date.now();
        let recognizedThisAttempt: string | undefined;
        let sourceFormulas: string[] | undefined;
        let modelThisAttempt: string | undefined;
        let upstreamMs: number | undefined;
        try {
            const format = result.outputFormat ?? "latex";
            if (!prepared) {
                const provider = this.provider();
                if (!provider) {
                    result.status = "unconfigured";
                    result.message = "请先使用邀请码登录；截图与公式图已保存";
                    return result;
                }
                prepared = this.request(
                    provider,
                    png ?? (await this.archives.readFormula(result)),
                    format,
                );
            }
            const decimalPlaces =
                format === "calculatorDecimal"
                    ? (result.decimalPlaces ?? this.decimalPlaces())
                    : undefined;
            const recognized = await prepared.response;
            upstreamMs = recognized.upstreamMs;
            recognizedThisAttempt = recognized.latex;
            sourceFormulas = recognized.sourceFormulas;
            modelThisAttempt = recognized.model;
            if (!(await applyRecognition(result, recognized, decimalPlaces)))
                return result;
            const outcome = await this.clipboard.copy(result.latex);
            if (outcome === "copied") {
                result.status = "copied";
                result.message = usesMathAcademyFormat(result)
                    ? "Math Academy 公式已复制"
                    : "识别结果已复制到剪贴板";
            } else {
                result.status = "review";
                result.message =
                    "识别完成，剪贴板写入未确认，请在结果区重试复制";
            }
        } catch (error) {
            result.status = "error";
            result.message =
                error instanceof Error &&
                ["TimeoutError", "AbortError"].includes(error.name)
                    ? "识别超时，截图已保存，可重试"
                    : error instanceof Error
                      ? error.message
                      : "识别失败，截图已保存";
        } finally {
            result.durationMs = Date.now() - start;
            result.attempts ??= [];
            result.attempts.push({
                startedAt: new Date(start).toISOString(),
                durationMs: result.durationMs,
                requestMs: prepared?.requestMs,
                upstreamMs,
                status: result.status,
                message: result.message,
                ...(recognizedThisAttempt !== undefined
                    ? {
                          recognizedLatex: recognizedThisAttempt,
                          sourceFormulas,
                          output: result.latex,
                          model: modelThisAttempt,
                      }
                    : {}),
            });
            try {
                await this.archives.saveResult(result);
            } catch {
                result.message += "；结果记录保存失败";
            }
            this.changed();
        }
        return result;
    }

    get(id: string) {
        const result = this.jobs.get(id);
        if (!result) throw new Error("识别任务不存在");
        return result;
    }

    clipboardStatus() {
        return this.clipboard.matching(
            [...this.jobs.values()].filter(
                (result) => result.status === "copied",
            ),
        );
    }

    async copyCaptureResult(
        id: string,
        partIndex?: number,
        editedPart?: string,
    ) {
        const result = this.get(id);
        if (result.status !== "copied" && result.status !== "review")
            throw Error("识别结果尚未就绪");
        const academy = usesMathAcademyFormat(result);
        const parts = formulaTextParts(result);
        if (partIndex !== undefined) {
            if (
                !academy ||
                !Number.isInteger(partIndex) ||
                partIndex < 0 ||
                partIndex >= parts.length
            )
                throw Error("无效的公式结果编号");
            if (result.outputIssue && editedPart === undefined)
                throw Error(result.outputIssue);
            if (editedPart !== undefined && typeof editedPart !== "string")
                throw Error("公式内容无效");
            await this.copyResultText(
                mathAcademyResults([editedPart ?? parts[partIndex]]).text,
            );
            return;
        }
        if (result.outputIssue) throw Error(result.outputIssue);
        await this.copyResultText(
            academy ? mathAcademyResults(parts).text : result.latex,
        );
    }

    async copy(id: string, text: string | string[]) {
        const result = this.get(id);
        if (result.status === "recognizing") throw Error("识别结果尚未就绪");
        const academy = usesMathAcademyFormat(result);
        const previous = formulaTextParts(result);
        const values = Array.isArray(text)
            ? text
            : text === result.latex && academy
              ? previous
              : [text];
        if (
            !result.latex ||
            !values.length ||
            values.length > 12 ||
            values.some(
                (value) =>
                    typeof value !== "string" ||
                    !value.trim() ||
                    value.length > 10000,
            ) ||
            (!academy && values.length !== 1)
        )
            throw Error("没有可复制的公式");
        const { parts, text: output } = academy
            ? mathAcademyResults(values)
            : { parts: values, text: values[0] };
        await this.copyResultText(output);
        if (
            result.latex !== output ||
            (academy &&
                (previous.length !== parts.length ||
                    previous.some((part, index) => part !== parts[index])))
        ) {
            result.displayParts = parts.map((part) =>
                academy &&
                calculatorOutput(result.outputFormat ?? "latex") &&
                numericDisplay(part)
                    ? { text: part }
                    : academy
                      ? { text: part, latex: part }
                      : displayPart(result, part),
            );
        }
        result.latex = output;
        result.outputIssue = undefined;
        result.status = "copied";
        result.message = academy
            ? "Math Academy 公式已复制"
            : "公式已复制到剪贴板";
        await this.archives.saveResult(result);
        this.changed();
        return result;
    }

    async copyResultText(text: string) {
        if (!text.trim()) throw new Error("没有可复制的公式");
        if ((await this.clipboard.copy(text)) !== "copied")
            throw new Error("剪贴板写入未确认，请重试复制");
    }
}
