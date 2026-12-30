import { edgeTray, watchInkEdges } from "../../browser/edge-tools.js";
import { prepareTypeset, typesetPreview } from "../../browser/preview-frame";
import "../../browser/edge-tools.css";
import { holdToShape, recognizeHeldShape } from "./holdShape";
import {
    type Bounds,
    boundsOf,
    overlaps,
    type Position,
    polylineMatchesLasso,
} from "./lassoGeometry";
import { type PressurePoint, pressurePreviewPath } from "./pressureGeometry";
import { readScribble, scribbleTargets } from "./scribbleErase";
import {
    bindCanvasClipboard,
    fitScreenshot,
    pasteTranslation,
    screenshot,
    trackPastePointer,
} from "./selectionShortcut";
import {
    arrowPoints,
    bindToolHover,
    diamondPoints,
    shapeTitles,
} from "./shapeTools";
import { toolIcon } from "./toolIcons";
import { toolStrip } from "./toolStrip";
import "./whiteboardEditor.css";

type Stroke = {
    kind: "pen" | keyof typeof shapeTitles;
    color: string;
    width: number;
    points: PressurePoint[];
    pressure?: true;
    sensitivity?: number;
    fill?: string;
    shadow?: number;
};
type Label = {
    kind: "text";
    color: string;
    x: number;
    y: number;
    text: string;
    fontSize?: number;
    formula?: Formula;
};
type Formula = { svg: string; width: number; height: number };
type Resize = { anchor: Position; handle: Position; factor: number };
type Raster = { data: string };
type Picture = Position & {
    kind: "image";
    color: string;
    width: number;
    height: number;
    raster: Raster;
};
const images = new WeakMap<Raster, HTMLImageElement | HTMLCanvasElement>();
type Item = Stroke | Label | Picture;
type Tool = Stroke["kind"] | "lasso" | "erase";

const board = document.querySelector<HTMLCanvasElement>("#board")!;
const tools = document.querySelector<HTMLElement>("#tools")!;
const context = board.getContext("2d")!;
const sceneSize = { width: board.width, height: board.height };
const initialPaperHeight = board.height;
const maxPaperHeight = 8192;
const maxPaperSnapshotPixels = 4_000_000;
const currentPastePointer = trackPastePointer(board);
const controls = new Map<Tool, HTMLButtonElement>();
const undo: Item[][] = [];
const redo: Item[][] = [];
let items: Item[] = [];
let measuredItems: Item[] | undefined;
let selected = new Set<number>();
let selectionId = 0;
let selectionPort: MessagePort | undefined;
let watch = false;
let revision = 0;
let pressureEnabled = true;
let pressureSensitivity = 50;
let styles: Record<
    string,
    { color?: string; fill?: string; width?: number; shadow?: number }
> = {};
let lassoRule: "intersect" | "contain" = "intersect";
let preview: { content: Item[]; bounds: Bounds; at: Position } | undefined;
// Keep original points immutable while the host scrolls or reflows. Undo entries
// share the same original objects and are projected onto the current viewport.
type Offset = Position & { scale: number; hidden?: boolean };
const originals = new WeakMap<Item, { key: string; source: Item }>();
let offsets = new Map<string, Offset>();
let pendingViewport: Map<string, Offset> | undefined;
function applyViewport(next: Map<string, Offset>) {
    offsets = next;
    items = items.map(projected);
    if ([...selected].some((i) => hidden(items[i]))) select();
}
let known = new Set<string>();
function original(item: Item) {
    let entry = originals.get(item);
    if (!entry) {
        entry = { key: crypto.randomUUID(), source: item };
        originals.set(item, entry);
    }
    return entry;
}
function hidden(item: Item) {
    const entry = originals.get(item);
    return !!entry && !!offsets.get(entry.key)?.hidden;
}
function projected(item: Item) {
    const entry = original(item);
    const offset = offsets.get(entry.key);
    if (!offset || offset.hidden) return entry.source;
    const base =
        offset.scale === 1
            ? entry.source
            : scaled(entry.source, {
                  anchor: { x: 0, y: 0 },
                  factor: offset.scale,
              });
    const result = moved(base, offset);
    originals.set(result, entry);
    return result;
}
function changed() {
    revision++;
    if (!watch) return;
    const entries = items.map(original);
    const keys = entries.map((entry) => entry.key);
    const scale =
        sceneSize.width / Math.max(1, board.getBoundingClientRect().width);
    const added = entries
        .filter((entry) => !known.has(entry.key))
        .map(({ key, source }) => ({
            key,
            item: source,
            bounds: itemGeometry(source).bounds,
        }));
    known = new Set(keys);
    selectionPort?.postMessage({ change: { revision, keys, added, scale } });
}
let selectionActions:
    | {
          calculate: boolean;
          copy?: boolean;
          busy: boolean;
          message?: string;
          id?: number;
      }
    | undefined;
let overlay = false;
let selectionAnchor: Position | undefined;
let selectionClipboard: Item[] = [];
let selectionClipboardBounds: Bounds;
let tool: Tool = "pen";
let locked = false;
let scribbleEnabled = true;
let holdShapeEnabled = true;
let snapped: Stroke | undefined;
let pointer: number | undefined;
let strokeStartedAt = 0;
let stroke: Stroke | undefined;
let vertices: PressurePoint[] = [];
let polygon: Position[] = [];
let start: Position | undefined;
let movement: Position | undefined;
let resizing: Resize | undefined;
let frame = 0;
let mirrorInk = false;
let bitmapPending = false;
let bitmapDirty = false;
let bottomEdge: ReturnType<typeof edgeTray> | undefined;

function publishInk() {
    if (!mirrorInk || !selectionPort) return;
    if (bitmapPending) {
        bitmapDirty = true;
        return;
    }
    bitmapPending = true;
    bitmapDirty = false;
    void createImageBitmap(board)
        .then((bitmap) => {
            if (mirrorInk && selectionPort) {
                try {
                    selectionPort.postMessage({ inkBitmap: bitmap }, [bitmap]);
                } catch (error) {
                    bitmap.close();
                    throw error;
                }
            } else {
                bitmap.close();
                bitmapPending = false;
            }
        })
        .catch(() => {
            bitmapPending = false;
            board.style.opacity = "";
            selectionPort?.postMessage({ mirrorError: true });
        });
}
const shapeHold = holdToShape(() => {
    if (!holdShapeEnabled || stroke?.kind !== "pen") return;
    const fitted = recognizeHeldShape(
        stroke.points,
        sceneSize.width / board.getBoundingClientRect().width,
    );
    if (!fitted) return;
    snapped = {
        kind: "pen",
        color: stroke.color,
        width: stroke.width,
        points: fitted.points,
    };
    render();
});
let english =
    document.documentElement.lang === "en" ||
    new URL(location.href).searchParams.get("lang") === "en";
const labels = new Map<HTMLButtonElement, [string, string]>();

function button(
    zh: string,
    en: string,
    action: () => void,
    parent: HTMLElement = tools,
) {
    const element = document.createElement("button");
    element.type = "button";
    labels.set(element, [zh, en]);
    element.textContent = english ? en : zh;
    element.addEventListener("click", () => {
        if (!locked) action();
    });
    parent.append(element);
    return element;
}

const shapeGroup = document.createElement("div");
shapeGroup.className = "whiteboardShapeGroup";
const shapeOptions = document.createElement("div");
shapeOptions.className = "whiteboardShapeOptions";
function showShapes(show: boolean) {
    if (show && locked) return;
    shapeOptions.hidden = !show;
    shapeTrigger.setAttribute("aria-expanded", String(show));
}
controls.set(
    "pen",
    button("画笔", "Pen", () => choose("pen")),
);
const shapeTrigger = button(
    "形状",
    "Shapes",
    () => showShapes(true),
    shapeGroup,
);
showShapes(false);
shapeGroup.append(shapeOptions);
tools.append(shapeGroup);
bindToolHover(
    shapeGroup,
    () => showShapes(true),
    () => {
        if (!shapeOptions.contains(document.activeElement)) showShapes(false);
    },
);
shapeGroup.addEventListener("focusout", (event) => {
    if (!shapeGroup.contains(event.relatedTarget as Node | null))
        showShapes(false);
});
shapeGroup.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
        showShapes(false);
        shapeTrigger.focus();
    }
});
for (const [name, [zh, en]] of Object.entries(shapeTitles)) {
    const mode = name as Tool;
    controls.set(
        mode,
        button(
            zh,
            en,
            () => {
                choose(mode);
                showShapes(false);
                board.focus({ preventScroll: true });
            },
            shapeOptions,
        ),
    );
}
controls.set(
    "lasso",
    button("套索", "Lasso", () => choose("lasso")),
);
controls.set(
    "erase",
    button("橡皮", "Eraser", () => choose("erase")),
);
const undoButton = button("撤销", "Undo", () => history(undo, redo));
const redoButton = button("重做", "Redo", () => history(redo, undo));
const scribbleButton = button("涂抹删除", "Scribble to erase", () => {
    scribbleEnabled = !scribbleEnabled;
    preferencesChanged({ scribbleEnabled });
    scribbleButton.setAttribute("aria-pressed", String(scribbleEnabled));
});
scribbleButton.setAttribute("aria-pressed", String(scribbleEnabled));
const holdButton = button("长按规整形状", "Hold to snap shapes", () => {
    holdShapeEnabled = !holdShapeEnabled;
    preferencesChanged({ holdShapeEnabled });
    holdButton.setAttribute("aria-pressed", String(holdShapeEnabled));
});
holdButton.setAttribute("aria-pressed", String(holdShapeEnabled));
const deleteButton = button("删除所选", "Delete selection", () =>
    remove(selected),
);
const clearButton = button("清屏", "Clear", () => {
    if (items.length) update([]);
});
const color = document.createElement("input");
color.type = "color";
color.value = "#c32631";
color.setAttribute("aria-label", english ? "Ink color" : "笔色");
const width = document.createElement("input");
width.type = "range";
width.min = "1";
width.max = "50";
width.value = "3";
width.setAttribute("aria-label", english ? "Stroke width" : "笔宽");
tools.append(color, width);
function preferencesChanged(preferences: Record<string, unknown>) {
    if (watch) selectionPort?.postMessage({ preferences });
}
color.addEventListener("change", () =>
    preferencesChanged({ penColor: color.value }),
);
width.addEventListener("change", () =>
    preferencesChanged({ penWidth: Number(width.value) }),
);
function configure(prefs: Record<string, unknown>) {
    if (prefs.drawingStyles && typeof prefs.drawingStyles === "object")
        styles = prefs.drawingStyles as typeof styles;
    if (
        typeof prefs.penColor === "string" &&
        /^#[0-9a-f]{6}$/i.test(prefs.penColor)
    )
        color.value = prefs.penColor;
    if (typeof prefs.penWidth === "number")
        width.value = String(prefs.penWidth);
    if (typeof prefs.scribbleEnabled === "boolean")
        scribbleEnabled = prefs.scribbleEnabled;
    if (typeof prefs.holdShapeEnabled === "boolean")
        holdShapeEnabled = prefs.holdShapeEnabled;
    if (typeof prefs.pressureEnabled === "boolean")
        pressureEnabled = prefs.pressureEnabled;
    if (typeof prefs.pressureSensitivity === "number")
        pressureSensitivity = Math.max(
            0,
            Math.min(100, prefs.pressureSensitivity),
        );
    if (prefs.lassoRule === "intersect" || prefs.lassoRule === "contain")
        lassoRule = prefs.lassoRule;
    scribbleButton.setAttribute("aria-pressed", String(scribbleEnabled));
    holdButton.setAttribute("aria-pressed", String(holdShapeEnabled));
}
if (window.parent === window) {
    const text = document.createElement("input");
    text.type = "text";
    text.maxLength = 1000;
    text.setAttribute("aria-label", english ? "Text" : "文字");
    tools.append(text);
    button("添加文字", "Add text", () => {
        if (text.value.trim()) {
            insert(text.value);
            text.value = "";
        }
    });
}

function choose(mode: Tool) {
    tool = mode;
    vertices = [];
    select();
    for (const [name, control] of controls)
        control.setAttribute("aria-pressed", String(name === mode));
    shapeTrigger.setAttribute(
        "aria-pressed",
        String(Object.hasOwn(shapeTitles, mode)),
    );
    render();
}

const actionGroup = document.createElement("div");
actionGroup.className = "whiteboardSelectionActions";
actionGroup.hidden = true;
const actionCalculate = button(
    "计算",
    "Calculate",
    () => requestSelectionAction("calculate"),
    actionGroup,
);
const actionMessage = document.createElement("output");
const actionCopy = button(
    "复制到白板",
    "Copy to whiteboard",
    () => requestSelectionAction("copy"),
    actionGroup,
);
actionMessage.setAttribute("role", "status");
actionGroup.append(actionMessage);
tools.append(actionGroup);

function requestSelectionAction(action: "calculate" | "copy") {
    if (selected.size && selectionActions?.[action] && !selectionActions.busy) {
        selectionPort?.postMessage({
            selectionAction: { action, id: selectionId },
        });
    }
}

function refreshSelectionActions() {
    actionGroup.hidden = !overlay || !selectionActions || !selected.size;
    actionCopy.hidden = !selectionActions?.copy;
    actionCopy.disabled = locked || !!selectionActions?.busy;
    actionCalculate.disabled =
        locked || !selectionActions?.calculate || selectionActions.busy;
    actionMessage.textContent =
        selectionActions?.id === selectionId
            ? selectionActions.message || ""
            : "";
    actionMessage.hidden = !actionMessage.textContent;
}

function select(next = new Set<number>()) {
    if (!selected.size && !next.size) return;
    selected = next;
    selectionAnchor = undefined;
    selectionPort?.postMessage({
        selection: { id: ++selectionId, count: next.size },
    });
    refreshSelectionActions();
}

function update(next: Item[], nextSelection?: Set<number>) {
    undo.push(items);
    if (undo.length > 80) undo.shift();
    redo.length = 0;
    items = next;
    select(nextSelection);
    changed();
    render();
}

function history(from: Item[][], to: Item[][]) {
    const next = from.pop();
    if (next) {
        to.push(items);
        items = watch && overlay ? next.map(projected) : next;
        select();
        changed();
        render();
    }
}

function remove(indices: Set<number>) {
    if (indices.size) update(items.filter((_, index) => !indices.has(index)));
}

function itemPath(item: Stroke) {
    if (item.pressure)
        return pressurePreviewPath({
            version: 1,
            points: item.points,
            width: item.width,
            sensitivity: item.sensitivity ?? 50,
        });
    const path = new Path2D();
    const [first] = item.points;
    const points = samples(item);
    path.moveTo(points[0].x, points[0].y);
    if (points.length === 1) path.lineTo(first[0] + 0.01, first[1]);
    for (const point of points.slice(1)) path.lineTo(point.x, point.y);
    return path;
}

function hitInk(item: Stroke) {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const [x, y] of item.points) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
    }
    const padding = item.width;
    return {
        bounds: {
            x: left - padding,
            y: top - padding,
            width: right - left + 2 * padding,
            height: bottom - top + 2 * padding,
        },
        draw: (surface: CanvasRenderingContext2D) => draw(item, false, surface),
    };
}

const formulaImages = new WeakMap<Formula, HTMLImageElement>();
const formulaScale = (item: Label) => (item.fontSize ?? 25) / 25;

async function loadFormula(formula: Formula, color: string) {
    if (formulaImages.has(formula)) return;
    if (
        typeof formula.svg !== "string" ||
        !formula.svg.startsWith("<svg ") ||
        formula.svg.length > 200_000 ||
        ![formula.width, formula.height].every(
            (size) => Number.isFinite(size) && size >= 1 && size <= 1600,
        )
    )
        throw Error("Invalid formula");
    // SVG is decoded as an image in the opaque-origin frame.
    const image = new Image();
    const url = URL.createObjectURL(
        new Blob([formula.svg.replaceAll("currentColor", color)], {
            type: "image/svg+xml",
        }),
    );
    try {
        image.src = url;
        await image.decode();
        formulaImages.set(formula, image);
    } finally {
        URL.revokeObjectURL(url);
    }
}

const committedPaths = new WeakMap<Stroke, Path2D>();
function draw(item: Item, highlighted = false, surface = context) {
    surface.fillStyle = surface.strokeStyle = highlighted
        ? "#2e67cf"
        : item.color;
    if (item.kind === "image") {
        surface.drawImage(
            images.get(item.raster)!,
            item.x,
            item.y,
            item.width,
            item.height,
        );
    } else if (item.kind === "text") {
        if (item.formula) {
            const image = formulaImages.get(item.formula);
            if (image) {
                const scale = formulaScale(item);
                const height = item.formula.height * scale;
                surface.drawImage(
                    image,
                    item.x,
                    item.y - height,
                    item.formula.width * scale,
                    height,
                );
                return;
            }
        }
        surface.font = `${item.fontSize ?? 25}px Cambria Math, serif`;
        surface.fillText(
            item.text,
            item.x,
            item.y,
            sceneSize.width - Math.max(item.x, 20),
        );
    } else {
        surface.lineWidth = item.width;
        surface.lineCap = surface.lineJoin = "round";
        let path = committedPaths.get(item);
        if (!path) {
            path = itemPath(item);
            if (item !== stroke) committedPaths.set(item, path);
        }
        surface.save();
        if (item.shadow) {
            surface.shadowColor = item.color;
            surface.shadowBlur = item.shadow;
        }
        if (item.fill && !item.pressure) {
            surface.fillStyle = item.fill;
            surface.fill(path);
        }
        if (item.pressure) surface.fill(path);
        else surface.stroke(path);
        surface.restore();
    }
}

function paint(guides = true, transparent = false) {
    if (overlay)
        context.setTransform(
            board.width / sceneSize.width,
            0,
            0,
            board.height / sceneSize.height,
            0,
            0,
        );
    if (overlay && (guides || transparent))
        context.clearRect(0, 0, sceneSize.width, sceneSize.height);
    else {
        context.fillStyle = "white";
        context.fillRect(0, 0, sceneSize.width, sceneSize.height);
    }
    items.forEach((item, index) => {
        if (hidden(item)) return;
        if (watch && overlay) {
            const { left, right, top, bottom } = itemGeometry(item).bounds;
            if (
                left > sceneSize.width + 16 ||
                top > sceneSize.height + 16 ||
                right < -16 ||
                bottom < -16
            )
                return;
        }
        const active = guides && selected.has(index);
        context.save();
        if (active && movement) context.translate(movement.x, movement.y);
        draw(active && resizing ? scaled(item, resizing) : item, active);
        context.restore();
    });
    if (!guides) return;
    if (preview) {
        const delta = pasteTranslation(preview.bounds, preview.at, {
            left: 0,
            top: 0,
            right: sceneSize.width,
            bottom: sceneSize.height,
        });
        context.save();
        context.globalAlpha = 0.55;
        for (const item of preview.content) draw(moved(item, delta), true);
        context.restore();
    }
    if (selected.size && !polygon.length) paintSelection();
    if (vertices.length && (tool === "polyline" || tool === "polygon"))
        draw({
            kind: tool,
            color: color.value,
            width: Number(width.value),
            points: vertices,
        });
    const ink = snapped ?? stroke;
    if (ink) draw(ink);
    if (!polygon.length) return;
    context.beginPath();
    for (const point of polygon) context.lineTo(point.x, point.y);
    context.closePath();
    context.setLineDash([8, 6]);
    context.lineWidth = 2;
    context.strokeStyle = "#2e67cf";
    context.stroke();
    context.setLineDash([]);
}

function render() {
    undoButton.disabled = locked || !undo.length;
    redoButton.disabled = locked || !redo.length;
    deleteButton.disabled = locked || !selected.size;
    refreshSelectionActions();
    if (!frame) {
        const drawFrame = () => {
            frame = 0;
            sizePaper();
            paint();
            publishInk();
        };
        frame = mirrorInk
            ? window.setTimeout(drawFrame, 16)
            : requestAnimationFrame(drawFrame);
    }
}

function sizePaper() {
    if (overlay) return;
    if (measuredItems !== items) {
        // Keep ink in the extended area reachable after resizing or reopening.
        let inkBottom = initialPaperHeight;
        for (const item of items) {
            const padding =
                item.kind === "image" || item.kind === "text" ? 0 : item.width;
            inkBottom = Math.max(
                inkBottom,
                itemGeometry(item).bounds.bottom + padding,
            );
        }
        board.style.setProperty(
            "--paper-aspect",
            String(sceneSize.width / Math.min(maxPaperHeight, inkBottom)),
        );
        measuredItems = items;
    }
    const { width, height } = board.getBoundingClientRect();
    if (!width || !height) return;
    // Keep the existing scene units across resizes. Only the bottom edge moves.
    sceneSize.height = Math.min(
        maxPaperHeight,
        Math.max(
            initialPaperHeight,
            Math.round((height * sceneSize.width) / width),
        ),
    );
    if (board.height !== sceneSize.height) board.height = sceneSize.height;
}

function point(event: PointerEvent): PressurePoint {
    const bounds = board.getBoundingClientRect();
    return [
        ((event.clientX - bounds.left) * sceneSize.width) / bounds.width,
        ((event.clientY - bounds.top) * sceneSize.height) / bounds.height,
        event.pressure,
    ];
}

function samples(item: Item): Position[] {
    if (item.kind === "image") {
        const { x, y, width, height } = item;
        return [
            { x, y },
            { x: x + width, y },
            { x: x + width, y: y + height },
            { x, y: y + height },
            { x, y },
        ];
    }
    if (item.kind === "text" && item.formula) {
        const scale = formulaScale(item);
        const left = item.x,
            right = left + item.formula.width * scale;
        const bottom = item.y,
            top = bottom - item.formula.height * scale;
        return [
            { x: left, y: top },
            { x: right, y: top },
            { x: right, y: bottom },
            { x: left, y: bottom },
            { x: left, y: top },
        ];
    }
    if (item.kind === "text")
        return [
            { x: item.x, y: item.y - (item.fontSize ?? 25) },
            {
                x:
                    item.x +
                    Math.min(
                        item.text.length * (item.fontSize ?? 25) * 0.54,
                        sceneSize.width - item.x,
                    ),
                y: item.y + (item.fontSize ?? 25) / 5,
            },
        ];
    const [x, y] = item.points[0];
    const [right, bottom] = item.points.at(-1) ?? item.points[0];
    if (item.kind === "rect") {
        return [
            { x, y },
            { x: right, y },
            { x: right, y: bottom },
            { x, y: bottom },
            { x, y },
        ];
    }
    if (item.kind === "ellipse" || item.kind === "circle") {
        const size = Math.max(Math.abs(right - x), Math.abs(bottom - y));
        const rx = (item.kind === "circle" ? size : Math.abs(right - x)) / 2;
        const ry = (item.kind === "circle" ? size : Math.abs(bottom - y)) / 2;
        const cx = Math.min(x, right) + rx,
            cy = Math.min(y, bottom) + ry;
        return Array.from({ length: 65 }, (_, index) => {
            const angle = (index * Math.PI) / 32;
            return {
                x: cx + rx * Math.cos(angle),
                y: cy + ry * Math.sin(angle),
            };
        });
    }
    if (item.kind === "diamond") {
        const points = diamondPoints(
            Math.min(x, right),
            Math.min(y, bottom),
            Math.abs(x - right),
            Math.abs(y - bottom),
        );
        return [...points, points[0]];
    }
    if (item.kind === "arrow") {
        const start = { x, y },
            end = { x: right, y: bottom };
        return [
            start,
            end,
            ...arrowPoints(start, end, item.width * 6, item.width * 5),
        ];
    }
    const points = item.points.map(([px, py]) => ({ x: px, y: py }));
    return item.kind === "polygon" && points.length > 2
        ? [...points, points[0]]
        : points;
}

const selectionGeometry = new WeakMap<
    Item,
    { points: Position[]; bounds: Bounds }
>();

function itemGeometry(item: Item) {
    let geometry = selectionGeometry.get(item);
    if (!geometry) {
        const points = samples(item);
        geometry = { points, bounds: boundsOf(points) };
        selectionGeometry.set(item, geometry);
    }
    return geometry;
}

function matching(
    boundary: Position[],
    candidates: Iterable<number> = items.keys(),
) {
    const area = boundsOf(boundary);
    const result = new Set<number>();
    for (const index of candidates) {
        if (hidden(items[index])) continue;
        const geometry = itemGeometry(items[index]);
        if (
            overlaps(area, geometry.bounds) &&
            (polylineMatchesLasso(
                geometry.points,
                boundary,
                tool === "lasso" ? lassoRule : "intersect",
            ) ||
                (items[index].kind === "image" &&
                    (tool !== "lasso" || lassoRule === "intersect") &&
                    polylineMatchesLasso(
                        boundary,
                        geometry.points,
                        "intersect",
                    )))
        )
            result.add(index);
    }
    return result;
}

function moved(item: Item, { x, y }: Position): Item {
    if (item.kind === "text" || item.kind === "image")
        return { ...item, x: item.x + x, y: item.y + y };
    return {
        ...item,
        points: item.points.map(([px, py, pressure]) => [
            px + x,
            py + y,
            pressure,
        ]),
    };
}

function scaled(
    item: Item,
    { anchor, factor }: Pick<Resize, "anchor" | "factor">,
): Item {
    const x = (value: number) => anchor.x + (value - anchor.x) * factor;
    const y = (value: number) => anchor.y + (value - anchor.y) * factor;
    if (item.kind === "image")
        return {
            ...item,
            x: x(item.x),
            y: y(item.y),
            width: item.width * factor,
            height: item.height * factor,
        };
    if (item.kind === "text") {
        return {
            ...item,
            x: x(item.x),
            y: y(item.y),
            fontSize: Math.max(
                5,
                Math.min(160, (item.fontSize ?? 25) * factor),
            ),
        };
    }
    return {
        ...item,
        width: Math.max(1, Math.min(50, item.width * factor)),
        points: item.points.map(([px, py, pressure]) => [
            x(px),
            y(py),
            pressure,
        ]),
    };
}

function selectionCorners() {
    const pad = (8 * sceneSize.width) / board.getBoundingClientRect().width;
    let x1 = Infinity,
        y1 = Infinity,
        x2 = -Infinity,
        y2 = -Infinity;
    for (const index of selected) {
        const item = items[index];
        for (const point of samples(resizing ? scaled(item, resizing) : item)) {
            const x = point.x + (movement?.x ?? 0),
                y = point.y + (movement?.y ?? 0);
            x1 = Math.min(x1, x);
            y1 = Math.min(y1, y);
            x2 = Math.max(x2, x);
            y2 = Math.max(y2, y);
        }
    }
    const top = Math.max(2, y1 - pad),
        bottom = Math.min(sceneSize.height - 2, y2 + pad);
    const left = Math.max(2, x1 - pad),
        right = Math.min(sceneSize.width - 2, x2 + pad);
    return [
        { x: left, y: top },
        { x: right, y: top },
        { x: right, y: bottom },
        { x: left, y: bottom },
    ];
}

function paintSelection() {
    const corners = selectionCorners();
    const unit = sceneSize.width / board.getBoundingClientRect().width;
    context.strokeStyle = "#2e67cf";
    context.lineWidth = unit;
    context.strokeRect(
        corners[0].x,
        corners[0].y,
        corners[2].x - corners[0].x,
        corners[2].y - corners[0].y,
    );
    for (const { x, y } of corners) {
        const radius = 4 * unit;
        context.fillStyle = "white";
        context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
        context.strokeRect(x - radius, y - radius, radius * 2, radius * 2);
    }
}

board.addEventListener("pointerdown", (event) => {
    if (locked || pointer !== undefined || event.button !== 0) return;
    board.focus({ preventScroll: true });
    if (preview) {
        const [x, y] = point(event);
        const { content, bounds } = preview;
        preview = undefined;
        pasteItems(content, bounds, { x, y });
        selectionPort?.postMessage({ placed: true });
        return;
    }
    if (tool === "polyline" || tool === "polygon") {
        if (vertices.length < 128 && event.detail <= 1)
            vertices.push(point(event));
        render();
        return;
    }
    pointer = event.pointerId;
    strokeStartedAt = event.timeStamp;
    if (event.isTrusted) board.setPointerCapture(pointer);
    const p = point(event);
    start = { x: p[0], y: p[1] };
    if (tool === "lasso" && selected.size) {
        const { x, y } = start;
        const corners = selectionCorners();
        const tolerance =
            (12 * sceneSize.width) / board.getBoundingClientRect().width;
        const corner = corners.findIndex(
            (p) => Math.hypot(p.x - x, p.y - y) <= tolerance,
        );
        if (corner !== -1) {
            resizing = {
                anchor: corners[(corner + 2) % 4],
                handle: corners[corner],
                factor: 1,
            };
            return;
        }
        const touched = matching(
            [
                { x: x - 20, y: y - 20 },
                { x: x + 20, y: y - 20 },
                { x: x + 20, y: y + 20 },
                { x: x - 20, y: y + 20 },
            ],
            selected,
        );
        if (touched.size) {
            movement = { x: 0, y: 0 };
            return;
        }
    }
    if (tool === "lasso" || tool === "erase") polygon = [start];
    else {
        const style = tool === "pen" ? undefined : styles[tool];
        stroke = {
            kind: tool,
            width: style?.width ?? Number(width.value),
            color: style?.color?.slice(0, 7) ?? color.value,
            fill: style?.fill,
            shadow: style?.shadow,
            points: [p],
            ...(tool === "pen" &&
                pressureEnabled &&
                event.pointerType === "pen" && {
                    pressure: true as const,
                    sensitivity: pressureSensitivity,
                }),
        };
    }
    if (
        tool === "pen" &&
        holdShapeEnabled &&
        !event.shiftKey &&
        (event.pointerType === "pen" || event.pointerType === "mouse")
    )
        shapeHold.move(event);
    render();
});
board.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointer || !start) return;
    const p = point(event);
    if (resizing) {
        const { anchor, handle } = resizing;
        const dx = handle.x - anchor.x,
            dy = handle.y - anchor.y;
        const change =
            ((p[0] - start.x) * dx + (p[1] - start.y) * dy) /
            Math.max(1, dx * dx + dy * dy);
        resizing.factor = Math.min(5, Math.max(0.2, 1 + change));
    } else if (movement) movement = { x: p[0] - start.x, y: p[1] - start.y };
    else if (stroke?.kind === "pen") {
        const holding =
            holdShapeEnabled &&
            !event.shiftKey &&
            (event.pointerType === "pen" || event.pointerType === "mouse");
        const moved = holding && shapeHold.move(event);
        if (!holding) shapeHold.clear();
        if (snapped && holding && !moved) return;
        snapped = undefined;
        if (stroke.points.length >= 6000) return;
        const events = event.getCoalescedEvents?.();
        stroke.points.push(
            ...(events?.length ? events : [event])
                .slice(0, 6000 - stroke.points.length)
                .map(point),
        );
    } else if (stroke) stroke.points[1] = p;
    else if (polygon.length < 512 && polygon.length) {
        const last = polygon.at(-1)!;
        if (Math.hypot(last.x - p[0], last.y - p[1]) >= 3)
            polygon.push({ x: p[0], y: p[1] });
    }
    render();
});
function end(commit: boolean, duration?: number) {
    shapeHold.clear();
    pointer = undefined;
    if (commit && stroke) {
        const unitsPerPixel =
            sceneSize.width / board.getBoundingClientRect().width;
        const scribble =
            !snapped &&
            duration !== undefined &&
            scribbleEnabled &&
            stroke.kind === "pen"
                ? readScribble(stroke.points, unitsPerPixel, duration)
                : null;
        const targets =
            scribble &&
            scribbleTargets(
                hitInk(stroke),
                items.flatMap((item, id) =>
                    item.kind === "pen" ? [{ id, ...hitInk(item) }] : [],
                ),
                unitsPerPixel,
            );
        if (targets?.size) remove(targets);
        else if (items.length < 1000) update([...items, snapped ?? stroke]);
    } else if (commit && resizing && Math.abs(resizing.factor - 1) > 0.01) {
        const transform = resizing;
        const sameSelection = new Set(selected);
        update(
            items.map((item, index) =>
                selected.has(index) ? scaled(item, transform) : item,
            ),
        );
        select(sameSelection);
    } else if (commit && movement && (movement.x || movement.y)) {
        const delta = movement;
        update(
            items.map((item, index) =>
                selected.has(index) ? moved(item, delta) : item,
            ),
            new Set(selected),
        );
    } else if (commit && start && tool === "erase") {
        const hits = new Set<number>();
        for (const { x, y } of polygon) {
            for (const index of matching([
                { x: x - 12, y: y - 12 },
                { x: x + 12, y: y - 12 },
                { x: x + 12, y: y + 12 },
                { x: x - 12, y: y + 12 },
            ]))
                hits.add(index);
        }
        remove(hits);
    } else if (commit && polygon.length > 2) select(matching(polygon));
    else if (commit && start && tool === "lasso" && !movement && !resizing) {
        const { x, y } = start;
        const index = items.findLastIndex(
            (item) =>
                item.kind === "image" &&
                overlaps(itemGeometry(item).bounds, {
                    left: x,
                    right: x,
                    top: y,
                    bottom: y,
                }),
        );
        select(index < 0 ? new Set() : new Set([index]));
    }
    movement = stroke = start = undefined;
    snapped = undefined;
    resizing = undefined;
    polygon = [];
    if (pendingViewport) {
        applyViewport(pendingViewport);
        pendingViewport = undefined;
    }
    render();
}
board.addEventListener("pointerup", (event) => {
    if (event.pointerId === pointer) {
        if (stroke?.kind === "pen" && !snapped && stroke.points.length < 6000) {
            const [x, y] = point(event);
            const last = stroke.points.at(-1)!;
            if (x !== last[0] || y !== last[1])
                stroke.points.push([x, y, last[2]]);
        }
        end(
            true,
            event.shiftKey ? undefined : event.timeStamp - strokeStartedAt,
        );
    }
});
board.addEventListener("lostpointercapture", () => {
    if (pointer !== undefined) end(false);
});
board.addEventListener("pointercancel", (event) => {
    if (event.pointerId === pointer) end(false);
});
window.addEventListener("blur", () => {
    if (pointer !== undefined) end(true);
});
board.addEventListener("pointermove", (event) => {
    if (!preview) return;
    const [x, y] = point(event);
    preview.at = { x, y };
    render();
});
function finishVertices() {
    if (locked || (tool !== "polyline" && tool !== "polygon")) return;
    if (vertices.length >= (tool === "polygon" ? 3 : 2) && items.length < 1000)
        update([
            ...items,
            {
                kind: tool,
                width: Number(width.value),
                color: color.value,
                points: vertices,
            },
        ]);
    vertices = [];
    render();
}
board.addEventListener("dblclick", finishVertices);
// Keep embedded images within the website's local scene archive budget.
function imageBudget(scene: Item[]) {
    let bytes = 0;
    let pixels = 0;
    for (const item of scene) {
        if (item.kind !== "image") continue;
        bytes += item.raster.data.length;
        const source = images.get(item.raster)!;
        pixels += source.width * source.height;
    }
    return bytes <= 10_000_000 && pixels <= 32_000_000;
}

const pasteError = document.createElement("output");
tools.append(pasteError);
function reportPasteError() {
    pasteError.textContent = english
        ? "Cannot paste image. Try a smaller screenshot."
        : "图片无法粘贴，请尝试较小的截图。";
    setTimeout(() => {
        pasteError.textContent = "";
    }, 4000);
}

function pasteItems(content: Item[], bounds: Bounds, target: Position) {
    const delta = pasteTranslation(bounds, target, {
        left: 0,
        top: 0,
        right: sceneSize.width,
        bottom: sceneSize.height,
    });
    const inserted = content.map((item) => moved(item, delta));
    const next = [...items, ...inserted];
    if (!imageBudget(next)) return reportPasteError();
    if (tool !== "lasso") choose("lasso");
    const first = items.length;
    update(next, new Set(inserted.map((_, index) => first + index)));
}

let generation = 0;
async function pasteImage(file: File, target?: Position) {
    const before = generation;
    const canvas = await screenshot(file);
    if (
        before !== generation ||
        locked ||
        pointer !== undefined ||
        vertices.length ||
        items.length >= 1000
    )
        return;
    const area = {
        left: 0,
        top: 0,
        right: sceneSize.width,
        bottom: sceneSize.height,
    };
    const scale = fitScreenshot(canvas, area);
    const width = canvas.width * scale,
        height = canvas.height * scale;
    const raster = { data: canvas.toDataURL("image/png") };
    if (raster.data.length > 3_000_000)
        raster.data = canvas.toDataURL("image/webp", 0.95);
    images.set(raster, canvas);
    pasteItems(
        [
            {
                kind: "image",
                raster,
                width,
                height,
                x: 0,
                y: 0,
                color: color.value,
            },
        ],
        { ...area, right: width, bottom: height },
        target ?? {
            x: (area.right - width) / 2,
            y: (area.bottom - height) / 2,
        },
    );
}

bindCanvasClipboard((_event, shortcut, image) => {
    if (locked || pointer !== undefined) return false;
    if (shortcut === "v") {
        if (vertices.length || items.length >= 1000) return false;
        const destination = currentPastePointer();
        const coordinates = destination && point(destination);
        const target = coordinates && { x: coordinates[0], y: coordinates[1] };
        if (image) void pasteImage(image, target).catch(reportPasteError);
        else if (
            target &&
            selectionClipboard.length &&
            items.length + selectionClipboard.length <= 1000
        )
            pasteItems(selectionClipboard, selectionClipboardBounds, target);
        else return false;
    } else {
        if (tool !== "lasso" || !selected.size) return false;
        selectionClipboard = items.filter((_, index) => selected.has(index));
        selectionClipboardBounds = boundsOf(
            selectionClipboard.flatMap((item) => {
                const { left, top, right, bottom } = itemGeometry(item).bounds;
                return [
                    { x: left, y: top },
                    { x: right, y: bottom },
                ];
            }),
        );
        if (shortcut === "x") remove(selected);
    }
    board.focus({ preventScroll: true });
    return true;
});
board.addEventListener("keydown", (event) => {
    if (locked) return;
    if (event.key === "Delete") remove(selected);
    else if (event.key === "Enter" && vertices.length) finishVertices();
    else if (event.key === "Escape" && (selected.size || vertices.length)) {
        vertices = [];
        select();
        render();
    } else if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "a"
    ) {
        choose("lasso");
        select(new Set(items.keys()));
        render();
    } else if (event.key.toLowerCase() === "d")
        choose(tool === "lasso" ? "pen" : "lasso");
    else if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "z"
    ) {
        if (event.shiftKey) history(redo, undo);
        else history(undo, redo);
    } else return;
    event.preventDefault();
});

function inkBottom() {
    return Math.max(
        10,
        ...items.map((item) => {
            if (item.kind === "text") return item.y;
            if (item.kind === "image") return item.y + item.height;
            return item.points.reduce(
                (bottom, [, y]) => Math.max(bottom, y),
                0,
            );
        }),
    );
}

async function insertFormula(value: { text: string; formula: Formula }) {
    if (
        locked ||
        pointer !== undefined ||
        items.length >= 1000 ||
        typeof value?.text !== "string" ||
        !value.text.trim() ||
        value.text.length > 4000 ||
        !value.formula
    )
        throw Error("Cannot write formula");
    const penColor = color.value;
    await loadFormula(value.formula, penColor);
    if (locked || pointer !== undefined || items.length >= 1000)
        throw Error("Cannot write formula");
    const { width, height } = value.formula;
    const scale = Math.min(
        1,
        (sceneSize.width - 48) / width,
        (sceneSize.height - 40) / height,
    );
    const label: Label = {
        kind: "text",
        text: value.text,
        formula: value.formula,
        color: penColor,
        fontSize: 25 * scale,
        x: 24,
        y: Math.min(inkBottom() + 14 + height * scale, sceneSize.height - 12),
    };
    update([...items, label]);
}

function insert(value: string) {
    const lines = value.trim().split(/\r?\n/).filter(Boolean).slice(0, 30);
    const y = Math.min(inkBottom() + 34, sceneSize.height - 28 * lines.length);
    const added = lines.map(
        (text, index): Label => ({
            kind: "text",
            text: text.slice(0, 1000),
            x: 24,
            y: y + index * 28,
            color: color.value,
        }),
    );
    if (items.length + added.length <= 1000 && added.length)
        update([...items, ...added]);
}

async function restore(
    scene: { version: number; items: Item[]; keys?: string[] },
    place = false,
) {
    if (
        scene?.version !== 1 ||
        !Array.isArray(scene.items) ||
        scene.items.length > 1000
    )
        throw Error("Invalid whiteboard scene");
    generation++;
    let imageBytes = 0,
        pixels = 0;
    let formulaBytes = 0;
    for (const item of scene.items) {
        if (!item || !/^#[\da-f]{6}$/i.test(item.color))
            throw Error("Invalid ink");
        if (item.kind === "image") {
            const data = item.raster?.data;
            if (typeof data !== "string") throw Error("Invalid image");
            imageBytes += data.length;
            if (
                ![item.x, item.y, item.width, item.height].every(
                    Number.isFinite,
                ) ||
                item.width <= 0 ||
                item.height <= 0 ||
                imageBytes > 10_000_000 ||
                !/^data:image\/(png|webp);base64,[A-Za-z0-9+/]+=*$/.test(data)
            )
                throw Error("Invalid image");
            const image = new Image();
            image.src = data;
            await image.decode();
            pixels += image.naturalWidth * image.naturalHeight;
            if (
                Math.max(image.naturalWidth, image.naturalHeight) > 2560 ||
                pixels > 32_000_000
            )
                throw Error("Image too large");
            images.set(item.raster, image);
        } else if (item.kind === "text") {
            if (
                !Number.isFinite(item.x) ||
                !Number.isFinite(item.y) ||
                typeof item.text !== "string" ||
                item.text.length > (item.formula ? 4000 : 1000) ||
                (item.fontSize !== undefined &&
                    (!Number.isFinite(item.fontSize) ||
                        item.fontSize < 5 ||
                        item.fontSize > 160))
            )
                throw Error("Invalid text");
            if (item.formula) {
                formulaBytes +=
                    typeof item.formula.svg === "string"
                        ? item.formula.svg.length
                        : 0;
                if (formulaBytes > 12_000_000)
                    throw Error("Formula data too large");
                await loadFormula(item.formula, item.color);
            }
        } else if (
            (item.kind !== "pen" && !Object.hasOwn(shapeTitles, item.kind)) ||
            !Number.isFinite(item.width) ||
            item.width < 1 ||
            item.width > 50 ||
            (item.sensitivity !== undefined &&
                !(
                    Number.isInteger(item.sensitivity) &&
                    item.sensitivity >= 1 &&
                    item.sensitivity <= 100
                )) ||
            (item.fill !== undefined &&
                !/^#[\da-f]{6}([\da-f]{2})?$/i.test(item.fill)) ||
            (item.shadow !== undefined &&
                !(
                    Number.isInteger(item.shadow) &&
                    item.shadow >= 0 &&
                    item.shadow <= 20
                )) ||
            !Array.isArray(item.points) ||
            !item.points.length ||
            item.points.length > 6500 ||
            item.points.some(
                (p) =>
                    !Array.isArray(p) ||
                    p.length !== 3 ||
                    !p.every(Number.isFinite),
            )
        )
            throw Error("Invalid stroke");
    }
    if (place) {
        if (
            !scene.items.length ||
            locked ||
            items.length + scene.items.length > 1000 ||
            !imageBudget([...items, ...scene.items])
        )
            throw Error("Invalid selection");
        const bounds = boundsOf(
            scene.items.flatMap((item) => {
                const { left, top, right, bottom } = itemGeometry(item).bounds;
                return [
                    { x: left, y: top },
                    { x: right, y: bottom },
                ];
            }),
        );
        preview = { content: scene.items, bounds, at: { x: 24, y: 32 } };
        board.focus({ preventScroll: true });
        render();
        return;
    }
    if (
        scene.keys &&
        (scene.keys.length !== scene.items.length ||
            new Set(scene.keys).size !== scene.keys.length ||
            !scene.keys.every(
                (key) => typeof key === "string" && key.length <= 64,
            ))
    )
        throw Error("Invalid object keys");
    pendingViewport = undefined;
    offsets.clear();
    known = new Set(scene.keys);
    preview = undefined;
    revision++;
    items = scene.items;
    scene.keys?.forEach((key, index) => {
        originals.set(items[index], { key, source: items[index] });
    });
    select();
    undo.length = 0;
    redo.length = 0;
    render();
}

function setLocked(value: boolean) {
    if (value) generation++;
    if (value && pointer !== undefined) end(true);
    if (value && vertices.length) finishVertices();
    locked = value;
    if (value) showShapes(false);
    for (const control of tools.querySelectorAll("button, input"))
        (control as HTMLButtonElement).disabled = value;
    render();
}

function encodePng(canvas: HTMLCanvasElement, limit = !overlay) {
    const pixels = canvas.width * canvas.height;
    if (limit && pixels > maxPaperSnapshotPixels) {
        // The website's recognition endpoint accepts at most four megapixels.
        const scale = Math.sqrt(maxPaperSnapshotPixels / pixels);
        const output = document.createElement("canvas");
        output.width = Math.floor(canvas.width * scale);
        output.height = Math.floor(canvas.height * scale);
        output
            .getContext("2d")!
            .drawImage(canvas, 0, 0, output.width, output.height);
        canvas = output;
    }
    const png = canvas.toDataURL("image/png").split(",")[1];
    if (!png) throw Error("Image unavailable");
    return new Blob(
        [Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0))],
        {
            type: "image/png",
        },
    );
}

function scene() {
    return { version: 1, items };
}

function snapshot(transparent = false) {
    sizePaper();
    paint(false, transparent);
    const png = encodePng(board);
    render();
    return {
        scene: scene(),
        png,
        empty: !items.some((item) => !hidden(item)),
        geometry: board.getBoundingClientRect().toJSON(),
        overlay,
        revision,
    };
}

function snapshotSelection() {
    if (!selected.size || pointer !== undefined) return null;
    sizePaper();
    const id = selectionId;
    const layer = document.createElement("canvas");
    layer.width = sceneSize.width;
    layer.height = sceneSize.height;
    const surface = layer.getContext("2d", { willReadFrequently: true })!;
    for (const index of selected) draw(items[index], false, surface);
    const { data } = surface.getImageData(0, 0, layer.width, layer.height);
    let left = layer.width,
        top = layer.height,
        right = -1,
        bottom = -1;
    for (let y = 0; y < layer.height; y++) {
        for (let x = 0; x < layer.width; x++) {
            if (data[(y * layer.width + x) * 4 + 3] === 0) continue;
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x);
            bottom = Math.max(bottom, y);
        }
    }
    if (right < left) return null;
    const cropped = document.createElement("canvas");
    const padding = 20;
    const w = right - left + 1,
        h = bottom - top + 1;
    cropped.width = Math.max(80, w + 2 * padding);
    cropped.height = Math.max(62, h + 2 * padding);
    const output = cropped.getContext("2d")!;
    output.fillStyle = "white";
    output.fillRect(0, 0, cropped.width, cropped.height);
    output.drawImage(layer, left, top, w, h, padding, padding, w, h);
    selectionAnchor = {
        x: left,
        y: Math.min(layer.height - 2, Math.max(24, bottom)),
    };
    const [index] = selected;
    const item = selected.size === 1 ? items[index] : undefined;
    const text = item?.kind === "text" ? item.text.trim() : undefined;
    const expression =
        text &&
        text.length <= 64 &&
        /^[\p{Script=Greek}a-z0-9_+*/^%.,()[\]=!<>×÷−≤≥≠√ \t-]+$/iu.test(
            text,
        ) &&
        !/[\p{L}\d][ \t]+[\p{L}\d]/u.test(text) &&
        (/^[\p{Script=Greek}a-z](?:_\d+)?$/iu.test(text) ||
            /[0-9_+*/^%=<>×÷−≤≥≠√()-]/u.test(text))
            ? text
            : undefined;
    return {
        id,
        scene: {
            version: 1,
            items: items.filter((_, index) => selected.has(index)),
        },
        png: encodePng(cropped, true),
        revision,
        crop: {
            left: left - padding,
            top: top - padding,
            width: cropped.width,
            height: cropped.height,
            scale:
                sceneSize.width /
                Math.max(1, board.getBoundingClientRect().width),
        },
        ...(expression ? { expression } : {}),
    };
}

function replaceSelection(value: { id: number; text: string }) {
    if (
        locked ||
        pointer !== undefined ||
        !selected.size ||
        !selectionAnchor ||
        value?.id !== selectionId ||
        typeof value.text !== "string" ||
        !value.text.trim() ||
        value.text.length > 64 ||
        /[\r\n]/.test(value.text)
    )
        return false;
    const first = Math.min(...selected);
    const label: Label = {
        kind: "text",
        ...selectionAnchor,
        text: value.text,
        color: items[first].color,
    };
    update(
        items.flatMap((item, index) =>
            index === first ? [label] : selected.has(index) ? [] : [item],
        ),
    );
    return true;
}

choose("pen");
new ResizeObserver(render).observe(board);
function enableOverlay(port: MessagePort, referenceViewportWidth: unknown) {
    // Preserve the whiteboard's ink units per displayed pixel independently
    // of the backing resolution, which also needs to cover high-DPI screens.
    const paperStyle = getComputedStyle(board.parentElement!);
    const paperPadding =
        Number.parseFloat(paperStyle.paddingInlineStart) +
        Number.parseFloat(paperStyle.paddingInlineEnd);
    const referenceWidth =
        typeof referenceViewportWidth === "number" &&
        Number.isFinite(referenceViewportWidth)
            ? referenceViewportWidth - paperPadding
            : 640;
    const inkScale = sceneSize.width / Math.max(64, referenceWidth);
    if (watch) port.postMessage({ inkScale });
    overlay = true;
    document.documentElement.dataset.overlay = "";
    tools.setAttribute("aria-label", english ? "Annotation tools" : "批注工具");
    board.setAttribute(
        "aria-label",
        english ? "Page annotations" : "全界面批注",
    );
    const size = () => {
        const { width, height } = board.getBoundingClientRect();
        if (width < 1 || height < 1) return;
        sceneSize.width = Math.max(1, Math.round(width * inkScale));
        sceneSize.height = Math.max(1, Math.round(height * inkScale));
        const rasterScale = Math.min(
            Math.max(inkScale, window.devicePixelRatio),
            8192 / Math.max(width, height),
            Math.sqrt(16_777_216 / (width * height)),
        );
        const rasterWidth = Math.max(1, Math.round(width * rasterScale));
        const rasterHeight = Math.max(1, Math.round(height * rasterScale));
        if (board.width !== rasterWidth) board.width = rasterWidth;
        if (board.height !== rasterHeight) board.height = rasterHeight;
        render();
    };
    const observer = new ResizeObserver(size);
    observer.observe(board);
    window.addEventListener("resize", size);
    size();
    document.addEventListener(
        "keydown",
        (event) => {
            if (event.key !== "Escape" || event.isComposing) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (pointer !== undefined) end(true);
            if (cancelPreview()) return;
            if (!shapeOptions.hidden) {
                showShapes(false);
                return;
            }
            if (selected.size) {
                select();
                render();
                return;
            }
            if (vertices.length) finishVertices();
            showShapes(false);
            port.postMessage({ escape: true });
        },
        true,
    );
}

function cancelPreview() {
    if (!preview) return false;
    preview = undefined;
    render();
    selectionPort?.postMessage({ placed: false });
    return true;
}
function installEdges(port: MessagePort, self: boolean) {
    document.documentElement.dataset.edges = "";
    const pen = controls.get("pen")!;
    const erase = controls.get("erase")!;
    toolIcon(pen, "draw");
    toolIcon(shapeTrigger, "shapes");
    toolIcon(controls.get("lasso")!, "free_select");
    toolIcon(erase, "eraser");
    toolIcon(undoButton, "last");
    toolIcon(redoButton, "next");
    toolIcon(deleteButton, "delete");
    toolIcon(clearButton, "clear");
    toolIcon(holdButton, "shapes");
    toolIcon(scribbleButton, "free_select");
    toolIcon(actionCalculate, "formula");
    toolIcon(actionCopy, "copy");
    for (const shape of [
        "line",
        "arrow",
        "rect",
        "circle",
        "polyline",
        "polygon",
    ] as const)
        toolIcon(controls.get(shape)!, shape);
    const ellipse = controls.get("ellipse")!;
    const diamond = controls.get("diamond")!;
    toolIcon(ellipse, "circle");
    toolIcon(diamond, "rect");
    ellipse.classList.add("inkEllipse");
    diamond.classList.add("inkDiamond");
    const strip = toolStrip(tools);
    const penOptions = document.createElement("div");
    const eraserOptions = document.createElement("div");
    penOptions.append(color, width, holdButton);
    eraserOptions.append(scribbleButton, clearButton);
    tools.append(penOptions, eraserOptions);
    strip.extend(pen, penOptions);
    strip.extend(erase, eraserOptions);
    shapeGroup.addEventListener("pointerenter", strip.hide);
    shapeTrigger.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowUp") return;
        event.preventDefault();
        strip.hide();
        showShapes(true);
        shapeOptions.querySelector("button")?.focus();
    });
    document.addEventListener(
        "keydown",
        (event) => {
            if (event.key === "Escape" && strip.hide()) {
                event.preventDefault();
                event.stopImmediatePropagation();
                board.focus({ preventScroll: true });
            }
        },
        true,
    );
    const bottom = edgeTray(
        tools,
        "bottom",
        english ? "Drawing tools" : "展开绘图工具",
    );
    bottomEdge = bottom;
    if (!self && location.protocol === "chrome-extension:") {
        // Reserve the collapsed tab and all visible tool surfaces inside the
        // iframe so native page controls cannot cut through the toolbar.
        let previousBounds = "";
        const reportTools = () => {
            const rects = [
                ...document.querySelectorAll(
                    "#tools[data-revealed], #tools[data-revealed] .inkShelf:not([hidden]), #tools[data-revealed] .inkFlyout:not([hidden]), #tools[data-revealed] .whiteboardShapeOptions:not([hidden]), .whiteboardSelectionActions:not([hidden]), .inkHoverLabel:not([hidden])",
                ),
            ]
                .flatMap((element) =>
                    [...element.getClientRects()].map((rect) => ({
                        left: Math.max(0, rect.left - 12),
                        top: Math.max(0, rect.top - 22),
                        right: Math.min(innerWidth, rect.right + 12),
                        bottom: Math.min(innerHeight, rect.bottom + 12),
                    })),
                )
                .filter(
                    (rect) => rect.right > rect.left && rect.bottom > rect.top,
                );
            const data = {
                toolBounds: rects,
                bottomRevealed: tools.hasAttribute("data-revealed"),
            };
            const identity = JSON.stringify(data);
            if (identity !== previousBounds) {
                previousBounds = identity;
                port.postMessage(data);
            }
        };
        new ResizeObserver(reportTools).observe(tools);
        new MutationObserver(reportTools).observe(document.body, {
            subtree: true,
            attributes: true,
            childList: true,
            attributeFilter: ["hidden", "data-revealed", "class", "style"],
        });
        tools.addEventListener("transitionend", reportTools);
        window.addEventListener("resize", reportTools);
        reportTools();
    }
    let top = (near: boolean, inCanvas?: boolean) =>
        port.postMessage({ topEdge: near, inCanvas });
    if (self) {
        const bar = document.createElement("div");
        document.body.append(bar);
        bar.append(actionGroup);
        const exit = button(
            "退出批注",
            "Exit",
            () => port.postMessage({ escape: true }),
            bar,
        );
        toolIcon(exit, "close");
        const actions = edgeTray(
            bar,
            "top",
            english ? "Annotation tools" : "展开批注操作",
        );
        top = (near) => actions.near(near);
    }
    watchInkEdges(bottom, top);
}

function language(value: unknown) {
    if (value !== "zh-CN" && value !== "en") return;
    english = value === "en";
    document.documentElement.lang = value;
    for (const [button, [zh, en]] of labels) {
        const label = english ? en : zh;
        if (button.classList.contains("inkTool")) {
            button.title = label;
            button.setAttribute("aria-label", label);
        } else button.textContent = label;
    }
    tools.setAttribute(
        "aria-label",
        overlay
            ? english
                ? "Annotation tools"
                : "批注工具"
            : english
              ? "Whiteboard tools"
              : "白板工具",
    );
    board.setAttribute(
        "aria-label",
        overlay
            ? english
                ? "Page annotations"
                : "全界面批注"
            : english
              ? "Whiteboard canvas"
              : "白板画布",
    );
    color.setAttribute("aria-label", english ? "Ink color" : "笔色");
    width.setAttribute("aria-label", english ? "Stroke width" : "笔宽");
    const tab = document.querySelector<HTMLButtonElement>(
        ".inkEdgeTab[data-edge=bottom]",
    );
    if (tab) {
        tab.title = english ? "Drawing tools" : "展开绘图工具";
        tab.setAttribute("aria-label", tab.title);
    }
}

function connect(event: MessageEvent) {
    if (
        window.parent === window ||
        event.source !== window.parent ||
        event.data?.type !== "annotation-whiteboard:v1" ||
        (location.protocol === "chrome-extension:" &&
            (!location.hash || event.data.ticket !== location.hash.slice(1))) ||
        !event.ports[0]
    )
        return;
    window.removeEventListener("message", connect);
    const port = event.ports[0];
    selectionPort = port;
    watch = event.data.watch === true;
    const floating = watch && Boolean(event.data.edgeTools);
    if (floating) installEdges(port, event.data.edgeTools === "self");
    if (watch) {
        document.addEventListener("keydown", (event) => {
            if (
                event.isComposing ||
                event.target instanceof HTMLInputElement ||
                event.repeat
            )
                return;
            if (
                floating &&
                (event.ctrlKey || event.metaKey) &&
                event.shiftKey &&
                event.code === "Enter"
            ) {
                event.preventDefault();
                event.stopImmediatePropagation();
                port.postMessage({ recognize: true });
                return;
            }
            if (
                event.key === "Escape" &&
                !overlay &&
                !cancelPreview() &&
                !selected.size &&
                shapeOptions.hidden
            )
                port.postMessage({ escape: true });
            if (
                overlay &&
                event.code === "Space" &&
                !event.altKey &&
                !event.metaKey &&
                !event.ctrlKey
            ) {
                event.preventDefault();
                port.postMessage({ pass: true });
            }
        });
        document.addEventListener("keyup", (event) => {
            if (event.code === "Space") port.postMessage({ pass: false });
        });
        if (event.data.overlay)
            board.addEventListener(
                "wheel",
                (event) => {
                    if (event.ctrlKey || event.metaKey || pointer !== undefined)
                        return;
                    event.preventDefault();
                    const unit =
                        event.deltaMode === 1
                            ? 16
                            : event.deltaMode === 2
                              ? innerHeight
                              : 1;
                    port.postMessage({
                        wheel: {
                            x: event.clientX,
                            y: event.clientY,
                            dx: event.deltaX * unit,
                            dy: event.deltaY * unit,
                        },
                    });
                },
                { passive: false },
            );
    }
    if (event.data.pageAnnotationShortcut === true) {
        document.addEventListener(
            "keydown",
            (key) => {
                if (
                    !key.altKey ||
                    key.ctrlKey ||
                    key.shiftKey ||
                    key.metaKey ||
                    key.isComposing ||
                    key.code !== "KeyW"
                )
                    return;
                key.preventDefault();
                key.stopImmediatePropagation();
                if (!key.repeat) port.postMessage({ annotatePage: true });
            },
            true,
        );
    }
    if (event.data.overlay === true)
        enableOverlay(port, event.data.referenceViewportWidth);
    if (floating) language(event.data.language || (english ? "en" : "zh-CN"));
    let reportGeometry = false;
    let lastReferenceWidth = 0;
    const geometry = () => {
        const referenceViewportWidth = document.documentElement.clientWidth;
        if (
            !overlay &&
            referenceViewportWidth > 0 &&
            referenceViewportWidth !== lastReferenceWidth
        ) {
            lastReferenceWidth = referenceViewportWidth;
            port.postMessage({ referenceViewportWidth });
        }
        if (!reportGeometry) return;
        const rect = board.getBoundingClientRect();
        const left = rect.left + board.clientLeft;
        const top = rect.top + board.clientTop;
        const width = board.clientWidth;
        const height = board.clientHeight;
        // A floating tray does not change the drawable rectangle.
        port.postMessage({
            geometry: {
                left,
                top,
                width,
                height,
                visibleTop: Math.max(
                    top,
                    floating ? 0 : tools.getBoundingClientRect().bottom,
                ),
                visibleRight: Math.min(
                    left + width,
                    document.documentElement.clientWidth,
                ),
                visibleBottom: Math.min(top + height, window.innerHeight),
            },
        });
    };
    const observer = new ResizeObserver(geometry);
    observer.observe(board);
    observer.observe(tools);
    window.addEventListener("resize", geometry);
    window.addEventListener("scroll", geometry, true);
    port.onmessage = async ({ data }) => {
        if (
            typeof data.mirrorInk === "boolean" &&
            overlay &&
            location.protocol === "chrome-extension:"
        ) {
            mirrorInk = data.mirrorInk;
            board.style.opacity = mirrorInk ? "0" : "";
            document.documentElement.toggleAttribute(
                "data-mirrored-ink",
                mirrorInk,
            );
            if (mirrorInk) {
                paint();
                publishInk();
            }
            return;
        }
        if (data.inkBitmapReceived === true) {
            bitmapPending = false;
            if (bitmapDirty) publishInk();
            return;
        }
        if (typeof data.edgePointer === "boolean") {
            bottomEdge?.near(data.edgePointer, true);
            return;
        }
        if (
            data.remotePointer &&
            mirrorInk &&
            location.protocol === "chrome-extension:"
        ) {
            const event = data.remotePointer;
            if (
                [
                    "pointerdown",
                    "pointermove",
                    "pointerup",
                    "pointercancel",
                ].includes(event.type)
            ) {
                board.dispatchEvent(new PointerEvent(event.type, event));
            } else if (event.type === "dblclick")
                board.dispatchEvent(new MouseEvent("dblclick", event));
            return;
        }
        const { id, command, value } = data;
        try {
            let result: unknown;
            if (command === "lock") setLocked(value === true);
            else if (command === "preferences") configure(value);
            else if (command === "language") language(value);
            else if (command === "revision") result = revision;
            else if (command === "prepareTypeset") await prepareTypeset();
            else if (command === "typeset")
                result = await typesetPreview(value);
            else if (command === "present") {
                // The scene is already restored. A visible iframe can still
                // be denied animation frames by the compositor, particularly
                // while changing a viewport. Paint synchronously and leave
                // the next display frame to the normal renderer.
                sizePaper();
                paint();
                publishInk();
            } else if (command === "place") await restore(value, true);
            else if (command === "cancelPlace") result = cancelPreview();
            else if (command === "viewport" && overlay && watch) {
                // A scroll or the previous stroke's anchor can arrive while
                // drawing. Reproject once after the gesture, never end it here.
                const next = new Map<string, Offset>(value);
                if (pointer !== undefined) pendingViewport = next;
                else {
                    applyViewport(next);
                    render();
                }
            } else if (command === "selectionActions" && overlay) {
                selectionActions = value || undefined;
                refreshSelectionActions();
            } else if (command === "focusCanvas" && overlay)
                board.focus({ preventScroll: true });
            else if (command === "reportGeometry") {
                reportGeometry = value === true;
                geometry();
            } else if (command === "scene") result = scene();
            else if (command === "snapshot")
                result = snapshot(value?.transparent === true);
            else if (command === "snapshotSelection" && !locked)
                result = snapshotSelection();
            else if (command === "replaceSelection")
                result = replaceSelection(value);
            else if (command === "restore") await restore(value);
            else if (command === "insertFormula") await insertFormula(value);
            else if (
                command === "insert" &&
                !locked &&
                typeof value === "string" &&
                value.length <= 4000
            )
                insert(value);
            else throw Error("Invalid whiteboard command");
            port.postMessage({ id, result });
        } catch {
            port.postMessage({ id, failed: true });
        }
    };
    port.postMessage({
        ready: 1,
        capabilities: [
            "place",
            "preferences",
            "viewport",
            "revision",
            "language",
        ],
        selection: { id: selectionId, count: selected.size },
    });
}
window.addEventListener("message", connect);
if (
    window.parent !== window &&
    location.protocol === "chrome-extension:" &&
    location.hash
)
    window.parent.postMessage(
        { type: "annotation-whiteboard:ready-to-connect" },
        "*",
    );
