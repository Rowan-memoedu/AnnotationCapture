import {
    ActiveSelection,
    type Canvas,
    type FabricObject,
    Group,
    Path,
    Point,
    util,
} from "fabric";
import type { LassoRule } from "../../../lib/annotation";
import { t } from "../../../lib/translate/translate";
import {
    boundsOf,
    overlaps,
    type Position,
    polylineMatchesLasso,
} from "./lassoGeometry";
import { isPressurePath } from "./pressureInk";
import { shapeMatchesLasso } from "./shapeGeometry";
import { isWhiteboard } from "./whiteboard";

function pathSampler() {
    const cache = new WeakMap<
        Path,
        {
            path: Path["path"];
            transform: string;
            scale: number;
            parts: { points: Position[]; closed: boolean }[];
        }
    >();
    return (object: Path) => {
        const matrix = object.calcTransformMatrix();
        const { x, y } = object.pathOffset;
        const transform = [...matrix, x, y].join(",");
        const cached = cache.get(object);
        if (cached?.path === object.path && cached.transform === transform)
            return cached;
        const scale = Math.max(
            Math.hypot(matrix[0], matrix[1]),
            Math.hypot(matrix[2], matrix[3]),
        );
        const paths: Path["path"][] = [];
        for (const command of object.path) {
            if (command[0] === "M" || !paths.length) paths.push([]);
            paths.at(-1)?.push(command);
        }
        const parts = paths.map((path) => {
            const segments = util.getPathSegmentsInfo(path);
            const length = segments.at(-1)?.length ?? 0;
            const samples = Math.min(
                10000,
                Math.max(0, Math.ceil((length * scale) / 2)),
            );
            const points: Position[] = [];
            let index = 0;
            let start = 0;
            let segmentPath = [path[index]];
            let segmentInfo = [segments[index]];
            for (let i = 0; i <= samples; i++) {
                const distance = samples ? (length * i) / samples : 0;
                while (
                    index < path.length - 1 &&
                    distance - start > segments[index].length
                ) {
                    start += segments[index++].length;
                    segmentPath = [path[index]];
                    segmentInfo = [segments[index]];
                }
                const p = util.getPointOnPath(
                    segmentPath,
                    distance - start,
                    segmentInfo,
                );
                if (p)
                    points.push(new Point(p.x - x, p.y - y).transform(matrix));
            }
            return { points, closed: path.at(-1)?.[0] === "Z" };
        });
        const geometry = { path: object.path, transform, scale, parts };
        cache.set(object, geometry);
        return geometry;
    };
}

export function installInkSelection(
    canvas: Canvas,
    history: () => void,
    select: () => void,
    pencil: () => void,
    setToolPressed: (pressed: boolean) => void,
) {
    let rule: LassoRule = "intersect";
    let mode: "off" | "select" | "erase" = "off";
    let pressedAt: number | undefined;
    let pressedFromSelection = false;
    let used = false;
    let pointer: number | undefined;
    let polygon: Position[] = [];
    let outlinePoints = "";
    let outlineFrame = 0;
    let lastPointer: Position;
    const samplePath = pathSampler();
    const upper = canvas.upperCanvasEl;
    upper.tabIndex = -1;
    const overlay = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "svg",
    );
    overlay.id = "ac-ink-lasso";
    overlay.setAttribute("aria-hidden", "true");
    overlay.style.cssText =
        "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9999;display:none";
    const outline = document.createElementNS(overlay.namespaceURI, "polygon");
    outline.setAttribute("stroke-width", "2");
    outline.setAttribute("stroke-dasharray", "6 4");
    overlay.append(outline);
    document.body.append(overlay);
    const hint = document.querySelector("#ac-selection-hint") as HTMLElement;
    function setRule(value: LassoRule) {
        rule = value;
    }

    function cancel() {
        mode = "off";
        pressedAt = undefined;
        polygon = [];
        overlay.style.display = "none";
        hint.textContent = "";
        upper.removeAttribute("data-ac-selection");
        setToolPressed(false);
    }
    function enter(value: "select" | "erase") {
        select();
        mode = value;
        canvas.discardActiveObject();
        canvas.selection = false;
        canvas.defaultCursor = "crosshair";
        upper.dataset.acSelection = value;
        setToolPressed(true);
        hint.textContent = t(
            value === "erase"
                ? "按住 D 圈选清除，松开恢复画笔"
                : "圈选后可剪切或复制，将指针移到目标位置后粘贴",
        );
    }
    function blocked(target: EventTarget | null) {
        const element = target instanceof Element ? target : null;
        return (
            !!element?.closest(
                "input,textarea,select,[contenteditable]:not([contenteditable='false']),[role='dialog'],.ac-overlay",
            ) ||
            document.querySelector(".ac-overlay,[role='dialog'][open]") !==
                null ||
            !!(canvas.getActiveObject() as { isEditing?: boolean } | undefined)
                ?.isEditing
        );
    }
    document.addEventListener(
        "keydown",
        (event) => {
            if (
                event.code !== "KeyD" ||
                event.ctrlKey ||
                event.altKey ||
                event.metaKey ||
                event.shiftKey ||
                event.isComposing ||
                blocked(event.target)
            )
                return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.repeat || pressedAt !== undefined) return;
            pressedFromSelection = mode === "select";
            enter("erase");
            pressedAt = performance.now();
            used = false;
        },
        true,
    );
    document.addEventListener(
        "keyup",
        (event) => {
            if (event.code !== "KeyD" || pressedAt === undefined) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            const tap = !used && performance.now() - pressedAt < 220;
            pressedAt = undefined;
            if (tap && !pressedFromSelection) enter("select");
            else {
                complete();
                cancel();
                pencil();
            }
        },
        true,
    );

    function complete() {
        overlay.style.display = "none";
        if (polygon.length < 3) return;
        const boundary = boundsOf(polygon);
        function matches(object: FabricObject): boolean {
            if (!object.visible) return false;
            if (object instanceof Group) {
                const children = object
                    .getObjects()
                    .filter((child) => child.visible);
                return (
                    children.length > 0 &&
                    (rule === "contain"
                        ? children.every(matches)
                        : children.some(matches))
                );
            }
            const { left, top, width, height } = object.getBoundingRect();
            if (
                !overlaps(boundary, {
                    left,
                    top,
                    right: left + width,
                    bottom: top + height,
                })
            )
                return false;
            if (object instanceof Path) {
                const { scale, parts } = samplePath(object);
                const hit = ({ points, closed }: (typeof parts)[number]) =>
                    polylineMatchesLasso(
                        points,
                        polygon,
                        rule,
                        object.stroke
                            ? (object.strokeWidth *
                                  (object.strokeUniform ? 1 : scale)) /
                                  2
                            : 0,
                    ) ||
                    ((isPressurePath(object) ||
                        (object.形状 === "arrow" && object.fill && closed)) &&
                        rule === "intersect" &&
                        polylineMatchesLasso(polygon, points, "intersect"));
                return (
                    parts.length > 0 &&
                    (rule === "contain" ? parts.every(hit) : parts.some(hit))
                );
            }
            const shapeMatch = shapeMatchesLasso(object, polygon, rule);
            if (shapeMatch !== undefined) return shapeMatch;
            const points = object.getCoords();
            return (
                polylineMatchesLasso([...points, points[0]], polygon, rule) ||
                (rule === "intersect" &&
                    polylineMatchesLasso(polygon, points, "intersect"))
            );
        }
        const objects = canvas
            .getObjects()
            .filter(
                (object) =>
                    !isWhiteboard(object) &&
                    object.selectable &&
                    matches(object),
            );
        polygon = [];
        if (!objects.length) return;
        if (mode === "erase") {
            canvas.remove(...objects);
            history();
        } else {
            canvas.setActiveObject(
                objects.length === 1
                    ? objects[0]
                    : new ActiveSelection(objects, { canvas }),
            );
        }
        canvas.requestRenderAll();
    }
    upper.addEventListener(
        "pointerdown",
        (event) => {
            if (mode === "off" || event.button !== 0 || pointer !== undefined)
                return;
            upper.focus({ preventScroll: true });
            if (
                mode === "select" &&
                canvas.getActiveObject() &&
                canvas.findTarget(event).target
            )
                return;
            event.preventDefault();
            event.stopImmediatePropagation();
            pointer = event.pointerId;
            used = true;
            canvas.discardActiveObject();
            polygon = [canvas.getScenePoint(event)];
            lastPointer = { x: event.clientX, y: event.clientY };
            outlinePoints = `${event.clientX},${event.clientY}`;
            outline.setAttribute("points", outlinePoints);
            outline.setAttribute("stroke", "var(--ac-lasso-color)");
            outline.setAttribute("fill", "var(--ac-lasso-fill)");
            overlay.style.display = "block";
            upper.setPointerCapture(pointer);
        },
        true,
    );
    function appendPoint(event: PointerEvent, spacing: number) {
        if (
            Math.hypot(
                event.clientX - lastPointer.x,
                event.clientY - lastPointer.y,
            ) <= spacing
        )
            return;
        lastPointer = { x: event.clientX, y: event.clientY };
        polygon.push(canvas.getScenePoint(event));
        outlinePoints += ` ${event.clientX},${event.clientY}`;
    }
    document.addEventListener(
        "pointermove",
        (event) => {
            if (event.pointerId !== pointer) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (mode === "off") return;
            appendPoint(event, 1);
            if (!outlineFrame)
                outlineFrame = requestAnimationFrame(() => {
                    outlineFrame = 0;
                    outline.setAttribute("points", outlinePoints);
                });
        },
        true,
    );
    function release(event: PointerEvent, cancelled = false) {
        if (event.pointerId !== pointer) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!cancelled && mode !== "off") {
            appendPoint(event, 0);
            complete();
        }
        polygon = [];
        overlay.style.display = "none";
        const id = pointer;
        pointer = undefined;
        if (upper.hasPointerCapture(id)) upper.releasePointerCapture(id);
    }
    document.addEventListener("pointerup", (event) => release(event), true);
    document.addEventListener(
        "pointercancel",
        (event) => release(event, true),
        true,
    );
    upper.addEventListener("lostpointercapture", () => {
        pointer = undefined;
        polygon = [];
        overlay.style.display = "none";
    });
    window.addEventListener("blur", () => {
        const active = mode !== "off";
        if (mode === "select" && pointer === undefined) return;
        cancel();
        if (pointer !== undefined && upper.hasPointerCapture(pointer))
            upper.releasePointerCapture(pointer);
        pointer = undefined;
        if (active) pencil();
    });
    canvas.on("object:modified", () => {
        if (mode === "select") history();
    });
    return {
        cancel,
        enter: () => enter("select"),
        setRule,
        canClipboard: (target: EventTarget | null, paste = false) =>
            (mode === "select" || (paste && mode === "off")) &&
            pointer === undefined &&
            !blocked(target),
    };
}
