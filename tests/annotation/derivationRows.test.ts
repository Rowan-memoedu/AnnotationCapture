import { describe, expect, it } from "vitest";
import { derivationRows } from "../../src/renderer/annotation/derivationRows";

function stroke(left: number, top: number, width: number, height: number) {
    return { getBoundingRect: () => ({ left, top, width, height }) };
}

describe("adjacent handwritten derivation lines", () => {
    it("keeps a stacked fraction with its equation and a dot with the next line", () => {
        const source = [
            stroke(30, 44, 70, 38),
            stroke(125, 21, 22, 28),
            stroke(116, 54, 61, 3),
            stroke(125, 66, 48, 31),
            stroke(200, 42, 54, 37),
        ];
        const prefix = [
            stroke(42, 111, 3, 3),
            stroke(35, 132, 26, 33),
            stroke(72, 136, 21, 22),
        ];
        const pair = derivationRows([...source, ...prefix], prefix[2]);
        expect(pair?.context.at(-1)?.objects).toEqual(source);
        expect(pair?.current.objects).toEqual(prefix);
    });

    it("keeps nearby preceding rows and still reads the current line on its own", () => {
        const older = stroke(20, 10, 130, 24);
        const equation = stroke(22, 76, 135, 25);
        const prefix = stroke(24, 126, 38, 26);
        expect(
            derivationRows([older, equation, prefix], prefix)?.context.map(
                (row) => row.objects,
            ),
        ).toEqual([[older], [equation]]);
        const column = stroke(410, 123, 40, 24);
        expect(derivationRows([equation, column], column)?.context).toEqual([]);
        expect(derivationRows([older, prefix], older)).toBeUndefined();
        expect(derivationRows([equation], equation)?.current.objects).toEqual([
            equation,
        ]);
    });
});
