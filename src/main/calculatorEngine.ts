import { join } from "node:path";
import { pathToFileURL } from "node:url";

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

export async function calculatorEngine() {
    const entry = pathToFileURL(
        join(calculatorDirectory(), "calculator-engine.js"),
    ).href;
    return (await import(/* @vite-ignore */ entry)) as SharedCalculator;
}
