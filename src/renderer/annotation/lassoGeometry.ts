import type { LassoRule } from "../../../lib/annotation";

export type Position = { x: number; y: number };
export type Bounds = {
    left: number;
    top: number;
    right: number;
    bottom: number;
};
const epsilon = 1e-7;
const cross = (a: Position, b: Position) => a.x * b.y - a.y * b.x;
const minus = (a: Position, b: Position) => ({ x: a.x - b.x, y: a.y - b.y });

function pointDistance(p: Position, a: Position, b: Position) {
    const d = minus(b, a);
    const length = d.x * d.x + d.y * d.y;
    const t = length
        ? Math.max(
              0,
              Math.min(1, ((p.x - a.x) * d.x + (p.y - a.y) * d.y) / length),
          )
        : 0;
    return Math.hypot(p.x - a.x - t * d.x, p.y - a.y - t * d.y);
}

export function insideLasso(point: Position, polygon: Position[]) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const a = polygon[i],
            b = polygon[j];
        if (
            point.x >= Math.min(a.x, b.x) - epsilon &&
            point.x <= Math.max(a.x, b.x) + epsilon &&
            point.y >= Math.min(a.y, b.y) - epsilon &&
            point.y <= Math.max(a.y, b.y) + epsilon &&
            pointDistance(point, a, b) < epsilon
        )
            return true;
        if (
            a.y > point.y !== b.y > point.y &&
            point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
        )
            inside = !inside;
    }
    return inside;
}

export function boundsOf(points: Position[]): Bounds {
    let left = Infinity,
        top = Infinity,
        right = -Infinity,
        bottom = -Infinity;
    for (const { x, y } of points) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
    }
    return { left, top, right, bottom };
}

export function overlaps(a: Bounds, b: Bounds, radius = 0) {
    const pad = radius + epsilon;
    return (
        a.left <= b.right + pad &&
        a.right >= b.left - pad &&
        a.top <= b.bottom + pad &&
        a.bottom >= b.top - pad
    );
}

export function polylineMatchesLasso(
    points: Position[],
    polygon: Position[],
    rule: LassoRule,
    radius = 0,
) {
    if (!points.length || polygon.length < 3) return false;
    if (!overlaps(boundsOf(points), boundsOf(polygon), radius)) return false;
    const edges = polygon.map((a, i) => {
        const b = polygon[(i + 1) % polygon.length];
        return { a, b, bounds: boundsOf([a, b]) };
    });
    const contained = (p: Position) =>
        insideLasso(p, polygon) &&
        (!radius ||
            edges.every(
                ({ a, b }) => pointDistance(p, a, b) + epsilon >= radius,
            ));
    if (rule === "contain" && !points.every(contained)) return false;
    if (rule === "intersect" && points.some((p) => insideLasso(p, polygon)))
        return true;
    for (let i = 0; i < points.length; i++) {
        const a = points[i],
            b = points[i + 1] ?? a,
            d = minus(b, a);
        const cuts = [0, 1];
        const segment = boundsOf([a, b]);
        for (const { a: c, b: e, bounds } of edges) {
            if (!overlaps(segment, bounds, radius)) continue;
            const edge = minus(e, c),
                denominator = cross(d, edge);
            const t = cross(minus(c, a), edge) / denominator;
            const u = cross(minus(c, a), d) / denominator;
            const crossing =
                Math.abs(denominator) > epsilon &&
                t >= 0 &&
                t <= 1 &&
                u >= 0 &&
                u <= 1;
            if (rule === "intersect" || radius) {
                const distance = crossing
                    ? 0
                    : Math.min(
                          pointDistance(a, c, e),
                          pointDistance(b, c, e),
                          pointDistance(c, a, b),
                          pointDistance(e, a, b),
                      );
                if (rule === "intersect" && distance <= radius + epsilon)
                    return true;
                if (rule === "contain" && distance + epsilon < radius)
                    return false;
            }
            if (crossing) cuts.push(t);
        }
        if (rule === "contain") {
            cuts.sort((x, y) => x - y);
            for (let j = 1; j < cuts.length; j++) {
                const t = (cuts[j - 1] + cuts[j]) / 2;
                if (
                    !insideLasso(
                        { x: a.x + t * d.x, y: a.y + t * d.y },
                        polygon,
                    )
                )
                    return false;
            }
        }
    }
    return rule === "contain";
}
