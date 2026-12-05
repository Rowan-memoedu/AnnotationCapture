import type { Position } from "./lassoGeometry";
import type { PressurePoint } from "./pressureGeometry";
import {
    collapseStrokeToLine,
    STROKE_LINE_LOCK_HOLD_MS,
    strokeLineLockStillDistSq,
} from "./strokeLineLock";

export type HeldShape = {
    kind: "line" | "circle" | "triangle" | "square";
    points: PressurePoint[];
};

const distance = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y);

function segmentDistance(p: Position, a: Position, b: Position) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    if (!lengthSq) return distance(p, a);
    const t = Math.max(
        0,
        Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq),
    );
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

// A closed path's starting point can lie on an edge. Simplify it from the
// far side, then test the resulting vertices cyclically.
function loopCorners(loop: Position[], tolerance: number) {
    let far = 0;
    for (let i = 1; i < loop.length; i++)
        if (distance(loop[0], loop[i]) > distance(loop[0], loop[far])) far = i;
    const points = [...loop.slice(far), ...loop.slice(0, far + 1)];
    const indices = new Set([0]);
    const pending = [[0, points.length - 1]];
    while (pending.length) {
        const [from, to] = pending.pop()!;
        let worst = tolerance;
        let index = -1;
        for (let i = from + 1; i < to; i++) {
            const error = segmentDistance(points[i], points[from], points[to]);
            if (error > worst) {
                worst = error;
                index = i;
            }
        }
        if (index === -1) continue;
        indices.add(index);
        pending.push([from, index], [index, to]);
    }
    const polygon = points.filter((_, i) => indices.has(i));
    const corners = polygon.filter((p, i) => {
        const prev = polygon[(i + polygon.length - 1) % polygon.length];
        const next = polygon[(i + 1) % polygon.length];
        return segmentDistance(p, prev, next) > tolerance;
    });
    // Near a corner the imperfect closing seam can leave two short sides
    // where the intended outline has one vertex.
    if (corners.length > 3) {
        const index = corners.findIndex(
            (p, i) =>
                distance(p, corners[(i + 1) % corners.length]) < tolerance * 4,
        );
        if (index !== -1) {
            const next = (index + 1) % corners.length;
            corners[index] = {
                x: (corners[index].x + corners[next].x) / 2,
                y: (corners[index].y + corners[next].y) / 2,
            };
            corners.splice(next, 1);
        }
    }
    return corners;
}

function polygonKind(vertices: Position[], diagonal: number) {
    if (vertices.length !== 3 && vertices.length !== 4) return;
    const edges = vertices.map((p, i) => {
        const q = vertices[(i + 1) % vertices.length];
        return { x: q.x - p.x, y: q.y - p.y };
    });
    const lengths = edges.map(({ x, y }) => Math.hypot(x, y));
    if (Math.min(...lengths) < diagonal * 0.24) return;
    const angles = edges.map((a, i) => {
        const b = edges[(i + 1) % edges.length];
        return Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y);
    });
    if (Math.abs(angles.reduce((sum, angle) => sum + angle, 0)) < 6) return;
    if (vertices.length === 3)
        return angles.every((angle) => Math.abs(angle) < 2.8)
            ? "triangle"
            : undefined;
    if (
        angles.every(
            (angle) => Math.abs(Math.abs(angle) - Math.PI / 2) < 0.43,
        ) &&
        Math.min(...lengths) >= Math.max(...lengths) * 0.72
    )
        return "square";
}

function fitSquare(corners: Position[]) {
    const x = corners.reduce((sum, p) => sum + p.x, 0) / 4;
    const y = corners.reduce((sum, p) => sum + p.y, 0) / 4;
    let axisX = 0;
    let axisY = 0;
    let perimeter = 0;
    for (let i = 0; i < 4; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % 4];
        const length = distance(a, b);
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        axisX += length * Math.cos(angle * 4);
        axisY += length * Math.sin(angle * 4);
        perimeter += length;
    }
    const angle = Math.atan2(axisY, axisX) / 4 - Math.PI / 4;
    const radius = perimeter / (4 * Math.SQRT2);
    return Array.from({ length: 4 }, (_, i) => ({
        x: x + radius * Math.cos(angle + (i * Math.PI) / 2),
        y: y + radius * Math.sin(angle + (i * Math.PI) / 2),
    }));
}

export function recognizeHeldShape(
    samples: PressurePoint[],
    unitsPerPixel: number,
): HeldShape | undefined {
    if (
        samples.length < 2 ||
        !Number.isFinite(unitsPerPixel) ||
        unitsPerPixel <= 0
    )
        return;
    const points = samples.map(([x, y, pressure]) => ({
        x: x / unitsPerPixel,
        y: y / unitsPerPixel,
        pressure,
    }));
    const line = collapseStrokeToLine(points);
    const toInk = ({ x, y }: Position, pressure = 0.5): PressurePoint => [
        x * unitsPerPixel,
        y * unitsPerPixel,
        pressure,
    ];
    if (line)
        return { kind: "line", points: line.map((p) => toInk(p, p.pressure)) };

    const first = points[0];
    const last = points.at(-1)!;
    let left = first.x,
        right = first.x,
        top = first.y,
        bottom = first.y;
    for (const p of points) {
        left = Math.min(left, p.x);
        right = Math.max(right, p.x);
        top = Math.min(top, p.y);
        bottom = Math.max(bottom, p.y);
    }
    const width = right - left;
    const height = bottom - top;
    const diagonal = Math.hypot(width, height);
    if (
        Math.min(width, height) < 14 ||
        distance(first, last) > Math.max(5, diagonal * 0.16)
    )
        return;
    const loop: Position[] = [
        { x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 },
        ...points.slice(1, -1),
    ];
    const corners = loopCorners(loop, Math.max(2, diagonal * 0.045));
    const kind = polygonKind(corners, diagonal);
    if (kind) {
        const fitted = kind === "square" ? fitSquare(corners) : corners;
        const edges = fitted.map(
            (p, i) => [p, fitted[(i + 1) % fitted.length]] as const,
        );
        if (
            loop.every(
                (p) =>
                    Math.min(
                        ...edges.map(([a, b]) => segmentDistance(p, a, b)),
                    ) <
                    diagonal * 0.105,
            )
        )
            return {
                kind,
                points: [...fitted, fitted[0]].map((p) => toInk(p)),
            };
    }

    if (Math.min(width, height) < Math.max(width, height) * 0.73) return;
    const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
    const radius = (width + height) / 4;
    if (
        loop.some((p) => Math.abs(distance(p, center) - radius) > radius * 0.19)
    )
        return;
    const angles = loop.map((p) => Math.atan2(p.y - center.y, p.x - center.x));
    const steps = angles.map((angle, i) => {
        const step = angles[(i + 1) % angles.length] - angle;
        return Math.atan2(Math.sin(step), Math.cos(step));
    });
    if (
        steps.some((step) => Math.abs(step) > Math.PI / 2) ||
        Math.abs(steps.reduce((sum, step) => sum + step, 0)) < 6 ||
        steps.reduce((sum, step) => sum + Math.abs(step), 0) > 7.6
    )
        return;
    return {
        kind: "circle",
        points: Array.from({ length: 65 }, (_, i) => {
            const angle = angles[0] + ((i % 64) * Math.PI) / 32;
            return toInk({
                x: center.x + radius * Math.cos(angle),
                y: center.y + radius * Math.sin(angle),
            });
        }),
    };
}

// MarkerOn v2.38.2, useDrawing.ts: start a timer at contact and rearm it
// only when the pointer travels outside the still anchor's radius.
export function holdToShape(recognize: () => void) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let anchor: Position | undefined;
    function clear() {
        clearTimeout(timer);
        timer = undefined;
        anchor = undefined;
    }
    return {
        move({
            clientX: x,
            clientY: y,
        }: Pick<PointerEvent, "clientX" | "clientY">) {
            if (
                anchor &&
                (x - anchor.x) ** 2 + (y - anchor.y) ** 2 <
                    strokeLineLockStillDistSq()
            )
                return false;
            clear();
            anchor = { x, y };
            timer = setTimeout(recognize, STROKE_LINE_LOCK_HOLD_MS);
            return true;
        },
        clear,
    };
}
