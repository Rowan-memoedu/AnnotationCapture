import {
    type FormulaDisplayPart,
    type FormulaResult,
    type OutputFormat,
    usesMathAcademyFormat,
} from "../../lib/annotation";
import { type Recognition, unwrapLatex } from "./formulaProvider";
import { mathAcademyOutput, mathAcademyResults } from "./mathAcademy";

export function recognitionRequest(format: OutputFormat) {
    const outputFormat: OutputFormat = calculatorOutput(format)
        ? "calculator"
        : format === "mathAcademy"
          ? "latex"
          : format;
    return { outputFormat, multipleFormulas: multipleOutput(format) };
}

function multipleOutput(format: OutputFormat) {
    return (
        calculatorOutput(format) ||
        format === "mathAcademy" ||
        format === "latex" ||
        format === "markdown" ||
        format === "inlineMath"
    );
}

export function calculatorOutput(format: OutputFormat) {
    return (
        format === "calculator" ||
        format === "calculatorCas" ||
        format === "calculatorDecimal"
    );
}

export function displayPart(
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

export function numericDisplay(text: string) {
    return /^[+-]?\d+(?:\.\d+)?(?: ± [+-]?\d+(?:\.\d+)?)?$/.test(text);
}

export async function applyRecognition(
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
        | "recognitionWarning"
        | "outputFormat"
        | "academyStudy"
    >,
    recognized: Recognition,
    decimalPlaces: number | undefined,
    calculateWhiteboardResult: typeof import("./whiteboardCalculator").calculateWhiteboardResult,
) {
    const format = result.outputFormat ?? "latex";
    const separator = format === "markdown" ? "\n\n,\n\n" : ", ";
    result.latex = recognized.formulas?.join(separator) ?? recognized.latex;
    result.recognizedLatex = recognized.latex;
    result.detectedType = recognized.detectedType;
    result.model = recognized.model;
    result.recognitionWarning = recognized.recognitionWarning;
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
    if (recognized.recognitionWarning) {
        result.status = "review";
        result.message = recognized.recognitionWarning;
        return false;
    }
    return true;
}
