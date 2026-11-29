import { join } from "node:path";
import { pathToFileURL } from "node:url";

type SharedCalculator = {
    warmCalculator: (module: string) => Promise<unknown>;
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
        nonZero?: string[];
    }>;
};

async function calculatorEngine() {
    const directory =
        process.env.ANNOTATION_CALCULATOR_ROOT ||
        join(process.resourcesPath, "calculator");
    const entry = pathToFileURL(join(directory, "calculator-engine.js")).href;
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
    try {
        const engine = await calculatorEngine();
        const result = await engine.calculateSelectedFormula({
            expression,
            cas,
            exact: true,
            decimalPlaces,
            latex,
        });
        if (latex) {
            if (!result.latex) throw Error("公式格式不兼容");
            return result.label
                ? `${result.label} = ${result.latex}`
                : result.latex;
        }
        const conditions = result.nonZero?.map((divisor) => `(${divisor}) ≠ 0`);
        return conditions?.length
            ? `${result.text}（当 ${conditions.join("，")}）`
            : result.text;
    } catch {
        throw new Error(
            cas
                ? "未能计算或化简，请检查选区和识别公式"
                : "未能精确计算，可调整选区或选择含 CAS 的格式",
        );
    }
}
