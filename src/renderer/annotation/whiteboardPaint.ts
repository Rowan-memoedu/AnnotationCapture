import type { Position } from "./lassoGeometry";
import { type PressurePoint, pressurePreviewPath } from "./pressureGeometry";
import { arrowPoints, diamondPoints, type shapeTitles } from "./shapeTools";

export type Stroke = {
    kind: "pen" | keyof typeof shapeTitles;
    color: string;
    width: number;
    points: PressurePoint[];
    pressure?: true;
    sensitivity?: number;
    fill?: string;
    shadow?: number;
};
export type Label = {
    kind: "text";
    color: string;
    x: number;
    y: number;
    text: string;
    fontSize?: number;
    formula?: Formula;
};
export type Formula = { svg: string; width: number; height: number };
export type Raster = { data: string };
export type Picture = Position & {
    kind: "image";
    color: string;
    width: number;
    height: number;
    raster: Raster;
};
export type Item = Stroke | Label | Picture;

export const images = new WeakMap<
    Raster,
    HTMLImageElement | HTMLCanvasElement
>();
export const formulaImages = new WeakMap<Formula, HTMLImageElement>();
export const formulaScale = (item: Label) => (item.fontSize ?? 25) / 25;

export function strokeSamples(item: Stroke): Position[] {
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
    const points = strokeSamples(item);
    path.moveTo(points[0].x, points[0].y);
    if (points.length === 1) path.lineTo(first[0] + 0.01, first[1]);
    for (const point of points.slice(1)) path.lineTo(point.x, point.y);
    return path;
}

const committedPaths = new WeakMap<Stroke, Path2D>();
export function paintItem(
    surface: CanvasRenderingContext2D,
    item: Item,
    sceneWidth: number,
    highlighted: boolean,
    live?: Stroke,
) {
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
            sceneWidth - Math.max(item.x, 20),
        );
    } else {
        surface.lineWidth = item.width;
        surface.lineCap = surface.lineJoin = "round";
        let path = committedPaths.get(item);
        if (!path) {
            path = itemPath(item);
            if (item !== live) committedPaths.set(item, path);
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
