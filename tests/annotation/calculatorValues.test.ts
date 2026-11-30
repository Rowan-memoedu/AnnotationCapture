import { describe, expect, it } from "vitest";
import { substituteCalculatorValues } from "../../src/main/whiteboardCalculator";

const variable = (name: string) => /^[\p{L}][\p{L}\d_]*$/u.test(name);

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
    ])("preserves grouping and exact constants in %s", (source, expected) => {
        expect(substituteCalculatorValues(source, variable)).toBe(expected);
    });

    it.each(["x;x=1;x=2", "x;x=y;y=x", "z;x=1", "z;x=1=2"])(
        "rejects ambiguous or unusable bindings in %s",
        (source) =>
            expect(() =>
                substituteCalculatorValues(source, variable),
            ).toThrow(),
    );
});
