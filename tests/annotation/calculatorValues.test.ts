import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recognitionCard } from "../../src/browser/result-card";
import {
    substitutionExpression,
    substitutionPlan,
} from "../../src/browser/result-substitution";
import {
    calculateWhiteboardFormula,
    calculateWhiteboardResult,
} from "../../src/main/whiteboardCalculator";

const calculatorUrl = pathToFileURL(
    resolve("scripts/build-inputs/calculator/calculator-engine.js"),
).href;

describe("substitution before the local calculator", () => {
    it.each([
        [
            "t^(2)+((3)/(2+5*t))-0.79;t=0.24",
            "(0.24)^(2)+((3)/(2+5*(0.24)))-0.79",
        ],
        ["z=x+y;x=y/2;y=3", "z=((3)/2)+(3)"],
        ["[[x,-x],[2,x]];x=1/3", "[[(1/3),-(1/3)],[2,(1/3)]]"],
        ["x_1+x;x_1=2;x=3", "(2)+(3)"],
        ["1e3+e3;e3=2", "1e3+(2)"],
        ["x+x", "x+x"],
    ])(
        "preserves grouping and exact constants in %s",
        async (source, expected) => {
            const { withCalculationBindings } = await import(calculatorUrl);
            expect(withCalculationBindings(source)).toBe(expected);
        },
    );

    it.each(["x;x=1;x=2", "x;x=y;y=x", "z;x=1", "z;x=1=2"])(
        "rejects ambiguous or unusable bindings in %s",
        async (source) => {
            const { withCalculationBindings } = await import(calculatorUrl);
            expect(() => withCalculationBindings(source)).toThrow();
        },
    );
});

describe("center and margin in the shared calculator", () => {
    beforeEach(() => {
        vi.stubEnv(
            "ANNOTATION_CALCULATOR_ROOT",
            resolve("scripts/build-inputs/calculator"),
        );
    });
    afterEach(() => vi.unstubAllEnvs());

    it("evaluates both parts in exact and rounded modes", async () => {
        await expect(
            calculateWhiteboardFormula("2+1±3/7", false),
        ).resolves.toBe("3 ± 3/7");
        await expect(
            calculateWhiteboardFormula("q=2+1±sqrt(2)/3", true, 3),
        ).resolves.toBe("q = 3 ± 0.471");
    });

    it("substitutes conditions in both parts and returns formula-field LaTeX", async () => {
        await expect(
            calculateWhiteboardFormula("x+1±x/3;x=2", true, 3, true),
        ).resolves.toBe("3 \\pm 0.667");
    });

    it("groups a symbolic margin with more than one term", async () => {
        const margin = await calculateWhiteboardFormula("x+y", true);
        await expect(calculateWhiteboardFormula("3±x+y", true)).resolves.toBe(
            `3 ± (${margin})`,
        );
    });

    it("uses the shared finite operator for a rounded value and exact CAS LaTeX", async () => {
        const expression = "sum(8^i/(e^8*factorial(i)),i,0,n);n=3";
        await expect(
            calculateWhiteboardFormula(expression, true, 3),
        ).resolves.toBe("0.042");
        await expect(
            calculateWhiteboardFormula("sum(1/k,k,1,4)", true, undefined, true),
        ).resolves.toBe("\\frac{25}{12}");
    });
});

describe("result editor variable substitution and recognition regression", () => {
    beforeEach(() => {
        vi.stubEnv(
            "ANNOTATION_CALCULATOR_ROOT",
            resolve("scripts/build-inputs/calculator"),
        );
    });
    afterEach(() => vi.unstubAllEnvs());

    it.each([
        ["3*((9-8*y)^-1)^(1/2)", ["y"]],
        ["x^2+y+z+x", ["x", "y", "z"]],
        ["sqrt(2)+pi+1e-3+ln(4)", []],
        ["q=sum(k*x,k,1,n)", ["x", "n"]],
        ["x_1+x", ["x_1", "x"]],
    ])("finds assignable variables in %s", (source, expected) => {
        expect(substitutionPlan(source).variables).toEqual(expected);
    });

    it("evaluates the recorded radical at y=0.105 in both output modes", async () => {
        const original = "3*((9-8*y)^-1)^(1/2)";
        const source = substitutionExpression(
            substitutionPlan(original),
            new Map([["y", "0.105"]]),
        );
        await expect(calculateWhiteboardFormula(source, true, 4)).resolves.toBe(
            "1.0502",
        );
        const exact = await calculateWhiteboardResult(source, true);
        expect(exact.text).not.toContain("y");
        expect(exact.latex).toContain("\\sqrt");
        expect(substitutionPlan(original).variables).toEqual(["y"]);
    });

    it("groups negative and fractional assignments and rejects missing values", async () => {
        const plan = substitutionPlan("2x+y+z;x=3");
        expect(() =>
            substitutionExpression(plan, new Map([["x", "1"]])),
        ).toThrow();
        const source = substitutionExpression(
            plan,
            new Map([
                ["x", "-2"],
                ["y", "1/3"],
                ["z", "4"],
            ]),
        );
        await expect(calculateWhiteboardFormula(source, true)).resolves.toBe(
            "1/3",
        );
    });

    // Recorded handwritten lower expression displayed 17.7; the equivalent
    // upper expression subsequently displayed 14.2. Both must reach the same
    // deterministic calculation through the recognition result pipeline.
    it.each([
        [
            "((9)/(10))*15+((1)/(10))*7",
            "\\frac{9}{10}\\times15+\\frac{1}{10}\\times7",
            "14.2",
        ],
        [
            "15*((9)/(10))+((7)/(10))",
            "15\\times\\frac{9}{10}+\\frac{7}{10}",
            "14.2",
        ],
        [
            "15*((9)/(10))-((7)/(10))",
            "15\\times\\frac{9}{10}-\\frac{7}{10}",
            "12.8",
        ],
    ])(
        "calculates the recorded weighted sum %s",
        async (source, ink, expected) => {
            const card = await recognitionCard(
                { latex: source, formulas: [source], sourceFormulas: [ink] },
                "calculatorDecimal",
                calculateWhiteboardResult,
                4,
            );
            expect(card.text).toBe(expected);
            expect(card.text).not.toBe("17.7");
            expect(card.calculationSource).toBe(source);
            expect(card.review).toBe(false);
        },
    );

    it("retains a usable original when decimal recognition needs assignments", async () => {
        const source = "sqrt(9/(9-8*y))";
        const card = await recognitionCard(
            {
                latex: source,
                formulas: [source],
                sourceFormulas: ["\\sqrt{\\frac{9}{9-8y}}"],
            },
            "calculatorDecimal",
            async () => {
                throw Error("Calculation needs review");
            },
            4,
        );
        expect(card.review).toBe(true);
        expect(card.calculationSource).toBe(source);
    });
});
