import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { FormulaDisplayPart } from "../../lib/annotation";

type SharedCalculator = {
    warmCalculator: (module: string) => Promise<unknown>;
    withCalculationBindings: (expression: string) => string;
    calculateSelectedFormula: (input: {
        expression: string;
        cas: boolean;
        exact?: boolean;
        decimalPlaces?: number;
        latex?: boolean;
    }) => Promise<{
        text: string;
        latex?: string;
        label?: string;
    }>;
};

function calculatorDirectory() {
    return (
        process.env.ANNOTATION_CALCULATOR_ROOT ||
        join(process.resourcesPath, "calculator")
    );
}

async function calculatorEngine() {
    const entry = pathToFileURL(
        join(calculatorDirectory(), "calculator-engine.js"),
    ).href;
    return (await import(/* @vite-ignore */ entry)) as SharedCalculator;
}

export async function warmWhiteboardCalculator() {
    await (await calculatorEngine()).warmCalculator("symbolic");
}

export async function calculateWhiteboardFormula(
    expression: string,
    cas: boolean,
    decimalPlaces?: number,
    latex = false,
) {
    const result = await calculateWhiteboardResult(
        expression,
        cas,
        decimalPlaces,
        latex,
    );
    if (!latex) return result.text;
    if (!result.latex) throw Error("公式格式不兼容");
    return result.latex;
}

export async function calculateWhiteboardResult(
    expression: string,
    cas: boolean,
    decimalPlaces?: number,
    includeLatex = true,
): Promise<FormulaDisplayPart> {
    try {
        const engine = await calculatorEngine();
        expression = engine.withCalculationBindings(expression);
        async function evaluate(part: string) {
            const result = await engine.calculateSelectedFormula({
                expression: part,
                cas,
                exact: true,
                decimalPlaces,
                latex: includeLatex,
            });
            // Only computed functions use the engine's upright "log" for a natural logarithm.
            const latex = result.latex?.replace(
                /\\mathrm\{log\}(?=\\left\()/g,
                "\\ln",
            );
            return {
                text: result.text,
                latex:
                    result.label && latex
                        ? `${result.label} = ${latex}`
                        : latex,
            };
        }
        const [center, margin, extra] = expression.split("±");
        if (margin === undefined) return await evaluate(center);
        if (!center.trim() || !margin.trim() || extra !== undefined)
            throw Error("正负号两侧的内容不完整");
        const [midpoint, width] = await Promise.all([
            evaluate(center),
            evaluate(margin),
        ]);
        const group = (value: string, latex: boolean) =>
            /[+-]/.test(value)
                ? latex
                    ? `\\left(${value}\\right)`
                    : `(${value})`
                : value;
        return {
            text: `${midpoint.text} ± ${group(width.text, false)}`,
            latex:
                midpoint.latex && width.latex
                    ? `${midpoint.latex} \\pm ${group(width.latex, true)}`
                    : undefined,
        };
    } catch (error) {
        if (
            decimalPlaces !== undefined &&
            error instanceof Error &&
            "code" in error &&
            error.code === "domain"
        ) {
            throw new Error("表达式无定义或无法得到有限实数，请检查原式");
        }
        throw new Error(
            cas
                ? "未能计算或化简，请检查选区和识别公式"
                : "未能精确计算，可调整选区或选择含 CAS 的格式",
        );
    }
}
