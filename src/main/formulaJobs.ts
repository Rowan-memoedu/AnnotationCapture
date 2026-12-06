import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
    type FormulaResult,
    type OutputFormat,
    outputFormats,
    type PixelRect,
    type ResultClipboardStatus,
} from "../../lib/annotation";
import type { ArchiveStore } from "./annotationArchive";
import type { FormulaProvider, Recognition } from "./formulaProvider";
import { mathAcademyOutput } from "./mathAcademy";
import {
    calculateWhiteboardFormula,
    warmWhiteboardCalculator,
} from "./whiteboardCalculator";

export type ClipboardPort = {
    revision: () => Promise<string>;
    readText: () => Promise<string>;
    writeText: (text: string) => Promise<void>;
};

type ClipboardReservation = {
    sequence: number;
    revision: Promise<string | null>;
};

export type PreparedFormula = ClipboardReservation & {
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

export class FormulaJobs {
    readonly jobs = new Map<string, FormulaResult>();
    private sequence = 0;
    private running = new Set<string>();
    constructor(
        private archives: ArchiveStore,
        private provider: () => FormulaProvider | null,
        private clipboard: ClipboardPort,
        private changed: () => void,
        private decimalPlaces = () => 3,
    ) {}

    async create(
        archiveId: string,
        png: string,
        rect: PixelRect,
        outputFormat: OutputFormat = "latex",
        decimalPlaces?: number,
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
        clipboard = this.reserveClipboard(),
    ): PreparedFormula {
        const startedAt = Date.now();
        const useCalculator = calculatorOutput(format);
        const multiple =
            useCalculator ||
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
            ...clipboard,
            startedAt,
            response,
            cancel: () => controller.abort(),
        };
        // The request can finish before the capture archive is available.
        void response.catch(() => {});
        return prepared;
    }

    reserveClipboard(): ClipboardReservation {
        return {
            sequence: ++this.sequence,
            revision: this.clipboard.revision().catch(() => null),
        };
    }

    async copyResult(
        text: string,
        reservation: ClipboardReservation,
        stillValid: () => boolean,
    ) {
        return this.copyVerified(
            text,
            await reservation.revision,
            () => reservation.sequence === this.sequence && stillValid(),
        );
    }

    private async clipboardMatches(text: string) {
        try {
            const contents = await this.clipboard.readText();
            return contents.replaceAll("\r\n", "\n") === text;
        } catch {
            return false;
        }
    }

    private async copyVerified(
        text: string,
        initialRevision: string | null,
        isCurrent: () => boolean,
        manual = false,
    ): Promise<ResultClipboardStatus> {
        const expected = text.replaceAll("\r\n", "\n");
        let attempted = false;
        for (const wait of [0, 24, 56]) {
            if (wait) await delay(wait);
            if (!isCurrent()) return "superseded";
            if (attempted && (await this.clipboardMatches(expected)))
                return "copied";
            if (!manual || wait) {
                if (initialRevision === null) return "unavailable";
                const revision = await this.clipboard
                    .revision()
                    .catch(() => null);
                if (!isCurrent()) return "superseded";
                if (revision === null) continue;
                if (revision !== initialRevision) return "changed";
            }
            attempted = true;
            try {
                await this.clipboard.writeText(text);
            } catch {
                // A clipboard owner can hold the native clipboard briefly.
            }
            if (await this.clipboardMatches(expected)) return "copied";
        }
        return "unavailable";
    }

    async run(id: string, png?: string, prepared?: PreparedFormula) {
        const result = this.get(id);
        if (this.running.has(id)) return result;
        this.running.add(id);
        result.status = "recognizing";
        result.outputIssue = undefined;
        result.message = "正在识别选定批注…";
        this.changed();
        const start = prepared?.startedAt ?? Date.now();
        let recognizedThisAttempt: string | undefined;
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
                const clipboard = this.reserveClipboard();
                prepared = this.request(
                    provider,
                    png ?? (await this.archives.readFormula(result)),
                    format,
                    clipboard,
                );
            }
            const decimalPlaces =
                format === "calculatorDecimal"
                    ? (result.decimalPlaces ?? this.decimalPlaces())
                    : undefined;
            const recognized = await prepared.response;
            upstreamMs = recognized.upstreamMs;
            const separator = format === "markdown" ? "\n\n,\n\n" : ", ";
            result.latex =
                recognized.formulas?.join(separator) ?? recognized.latex;
            result.recognizedLatex = recognized.latex;
            recognizedThisAttempt = recognized.latex;
            modelThisAttempt = recognized.model;
            result.detectedType = recognized.detectedType;
            result.model = recognized.model;
            if (calculatorOutput(format)) {
                if (recognized.calculatorSupported === false) {
                    result.status = "review";
                    result.message = "已识别原式，但计算器暂不支持这种写法";
                    return result;
                }
                try {
                    const academy = format === "calculatorCas";
                    const calculated = await Promise.all(
                        (recognized.formulas ?? [recognized.latex]).map(
                            (formula) =>
                                calculateWhiteboardFormula(
                                    formula,
                                    format !== "calculator",
                                    decimalPlaces,
                                    academy,
                                ),
                        ),
                    );
                    result.latex = calculated.join(separator);
                    if (academy)
                        result.latex = calculated
                            .map(mathAcademyOutput)
                            .join(separator);
                } catch (error) {
                    result.status = "review";
                    result.message =
                        error instanceof Error ? error.message : "计算未完成";
                    return result;
                }
            } else if (result.outputFormat === "mathAcademy") {
                try {
                    result.latex = mathAcademyOutput(recognized.latex);
                } catch (error) {
                    result.status = "review";
                    result.outputIssue =
                        error instanceof Error
                            ? error.message
                            : "公式格式不兼容";
                    result.message = result.outputIssue;
                    return result;
                }
            }
            const outcome = await this.copyResult(
                result.latex,
                prepared,
                () => result.status === "recognizing",
            );
            if (outcome === "copied") {
                result.status = "copied";
                result.message =
                    result.outputFormat === "mathAcademy" ||
                    format === "calculatorCas"
                        ? "Math Academy 公式已复制"
                        : "识别结果已复制到剪贴板";
            } else if (result.status === "recognizing") {
                result.status = "review";
                result.message = {
                    changed: "识别完成，剪贴板已有新内容，请在结果区复制",
                    superseded: "识别完成，已开始新的识别，请在结果区复制",
                    unavailable:
                        "识别完成，剪贴板写入未确认，请在结果区重试复制",
                }[outcome];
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
                          output: result.latex,
                          model: modelThisAttempt,
                      }
                    : {}),
            });
            this.running.delete(id);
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

    async copy(id: string, text: string) {
        const result = this.get(id);
        if (!result.latex || !text.trim() || text.length > 10000)
            throw new Error("没有可复制的公式");
        const output =
            result.outputFormat === "mathAcademy"
                ? mathAcademyOutput(text)
                : text;
        const revision = await this.clipboard.revision().catch(() => null);
        if (
            (await this.copyVerified(output, revision, () => true, true)) !==
            "copied"
        )
            throw new Error("剪贴板写入未确认，请重试复制");
        result.latex = output;
        result.outputIssue = undefined;
        result.status = "copied";
        result.message =
            result.outputFormat === "mathAcademy"
                ? "Math Academy 公式已复制"
                : "公式已复制到剪贴板";
        await this.archives.saveResult(result);
        this.changed();
        return result;
    }
}
