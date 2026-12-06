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

export function substituteCalculatorValues(
    source: string,
    assignable: (name: string) => boolean,
) {
    const [formula, ...assignments] = source
        .split(";")
        .map((part) => part.trim());
    if (!assignments.length) return formula;
    const bindings = new Map<string, string>();
    for (const assignment of assignments) {
        const [name, value, extra] = assignment
            .split("=")
            .map((part) => part.trim());
        if (
            !assignable(name) ||
            !value ||
            extra !== undefined ||
            bindings.has(name)
        )
            throw new Error("给定变量的写法无效");
        bindings.set(name, value);
    }
    const expanded = new Map<string, string>();
    const resolving = new Set<string>();
    const variable = /(?<![\p{L}\p{M}\p{Nd}_])[\p{L}][\p{L}\p{M}\p{Nd}_]*/gu;
    function substitute(expression: string): string {
        const result = expression.replace(variable, (name) => {
            const value = bindings.get(name);
            if (value === undefined) return name;
            const previous = expanded.get(name);
            if (previous !== undefined) return previous;
            if (resolving.has(name)) throw new Error("给定变量循环引用");
            resolving.add(name);
            const replacement = "(" + substitute(value) + ")";
            resolving.delete(name);
            expanded.set(name, replacement);
            return replacement;
        });
        if (result.length > 400) throw new Error("代入后的表达式过长");
        return result;
    }
    const equals = formula.indexOf("=");
    const label = equals >= 0 ? formula.slice(0, equals + 1) : "";
    const result = substitute(formula.slice(label.length));
    if (!expanded.size) throw new Error("选中的表达式没有使用给定变量");
    return label + result;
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
        if (expression.includes(";")) {
            const policy = pathToFileURL(
                join(calculatorDirectory(), "calculator-policy.js"),
            ).href;
            const { assignableVariable } = (await import(
                /* @vite-ignore */ policy
            )) as {
                assignableVariable: (name: string) => boolean;
            };
            expression = substituteCalculatorValues(
                expression,
                assignableVariable,
            );
        }
        async function evaluate(part: string) {
            const result = await engine.calculateSelectedFormula({
                expression: part,
                cas,
                exact: true,
                decimalPlaces,
                latex,
            });
            if (!latex) return result.text;
            if (!result.latex) throw Error("公式格式不兼容");
            return result.label
                ? `${result.label} = ${result.latex}`
                : result.latex;
        }
        const [center, margin, extra] = expression.split("±");
        if (margin === undefined) return await evaluate(center);
        if (!center.trim() || !margin.trim() || extra !== undefined)
            throw Error("正负号两侧的内容不完整");
        const [midpoint, width] = await Promise.all([
            evaluate(center),
            evaluate(margin),
        ]);
        const groupedWidth = /[+-]/.test(width)
            ? latex
                ? `\\left(${width}\\right)`
                : `(${width})`
            : width;
        return `${midpoint}${latex ? " \\pm " : " ± "}${groupedWidth}`;
    } catch {
        throw new Error(
            cas
                ? "未能计算或化简，请检查选区和识别公式"
                : "未能精确计算，可调整选区或选择含 CAS 的格式",
        );
    }
}
