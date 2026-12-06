import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calculateWhiteboardFormula } from "../../src/main/whiteboardCalculator";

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
