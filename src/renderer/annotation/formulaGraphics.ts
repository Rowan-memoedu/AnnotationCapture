import { Color, type FabricObject, loadSVGFromString, util } from "fabric";
import type { FormulaFont } from "../../../lib/annotation";
import { invoke } from "../../../lib/annotationIpc";
import { encodeCanvasPng } from "./canvasPng";
import { type InkBox, unionBox } from "./derivationRows";
import type { DrawingCanvas } from "./drawingCanvas";
import { inkColor } from "./pressureInk";

export type InkObject = FabricObject & {
    acInk?: string;
    acBatch?: string;
    acFormula?: {
        latex: string;
        font: FormulaFont;
        color: string;
        source: object[];
    };
};

export function inkBox(objects: InkObject[]) {
    const box = objects.map((o) => o.getBoundingRect()).reduce(unionBox);
    const left = Math.floor(box.left),
        top = Math.floor(box.top);
    return {
        left,
        top,
        width: Math.ceil(box.left + box.width) - left,
        height: Math.ceil(box.top + box.height) - top,
    };
}

export function formulaColor(object: InkObject) {
    const color = inkColor(object);
    return typeof color === "string"
        ? `#${new Color(color).toHex().toLowerCase()}`
        : "#ff0000";
}

export function formulaInkPng(
    canvas: DrawingCanvas,
    objects: InkObject[],
    box: InkBox,
) {
    const left = Math.floor(box.left) - 8,
        top = Math.floor(box.top) - 8;
    const width = Math.ceil(box.left + box.width) - left + 8;
    const height = Math.ceil(box.top + box.height) - top + 8;
    const selected = new Set<object>(objects);
    const ink = canvas.toCanvasElement(1, {
        left,
        top,
        width,
        height,
        filter: (o) => selected.has(o),
    });
    const white = document.createElement("canvas");
    white.width = width;
    white.height = height;
    const ctx = white.getContext("2d")!;
    ctx.drawImage(ink, 0, 0);
    // Recognition reads stroke shapes even when the pen is white or translucent.
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = "black";
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height);
    return encodeCanvasPng(white);
}

export async function renderFormulaGroup(
    canvas: DrawingCanvas,
    latex: string,
    font: FormulaFont,
    color: string,
) {
    const svg = await invoke("typeset", latex, font, color);
    await canvas.waitForStrokeEnd();
    const result = await loadSVGFromString(svg);
    const group = util.groupSVGElements(
        result.objects.filter((o): o is FabricObject => !!o),
        result.options,
    ) as InkObject;
    const baseline = (result.options.minY ?? 0) - group.getBoundingRect().top;
    return { group, baseline };
}
