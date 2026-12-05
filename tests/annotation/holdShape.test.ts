import { describe, expect, it, vi } from "vitest";
import {
    holdToShape,
    recognizeHeldShape,
} from "../../src/renderer/annotation/holdShape";
import type { PressurePoint } from "../../src/renderer/annotation/pressureGeometry";

const polygon = (vertices: [number, number][]): PressurePoint[] =>
    vertices.flatMap(([x, y], i) => {
        const [nextX, nextY] = vertices[(i + 1) % vertices.length];
        return Array.from({ length: 12 }, (_, j) => [
            x + ((nextX - x) * j) / 12 + Math.sin(j) * 1.4,
            y + ((nextY - y) * j) / 12 + Math.cos(j) * 1.4,
            0.5,
        ]);
    });

describe("draw and hold", () => {
    it("recognizes representative mouse and pen trajectories at either device scale", () => {
        const cases: [PressurePoint[], string][] = [
            [
                [
                    [0, 0, 0.5],
                    [40, 2, 0.6],
                    [80, -2, 0.2],
                    [120, 0, 0.1],
                ],
                "line",
            ],
            [
                polygon([
                    [0, 0],
                    [58, 5],
                    [59, 64],
                    [4, 62],
                ]),
                "square",
            ],
            [
                polygon([
                    [0, 0],
                    [81, 45],
                    [4, 90],
                ]),
                "triangle",
            ],
            [
                Array.from({ length: 64 }, (_, i): PressurePoint => {
                    const angle = (i * Math.PI) / 32;
                    const radius = 40 + 2 * Math.sin(i * 0.41);
                    return [
                        radius * Math.cos(angle),
                        radius * Math.sin(angle),
                        0.6,
                    ];
                }),
                "circle",
            ],
        ];
        for (const [points, kind] of cases) {
            for (const scale of [0.5, 1, 2]) {
                const result = recognizeHeldShape(
                    points.map(([x, y, pressure]) => [
                        x * scale,
                        y * scale,
                        pressure,
                    ]),
                    scale,
                );
                expect(result?.kind).toBe(kind);
                if (kind !== "line")
                    expect(result?.points[0]).toEqual(result?.points.at(-1));
            }
        }
    });
    it("keeps taps, elbows, open arcs and zigzags as drawn", () => {
        const cases: PressurePoint[][] = [
            [
                [0, 0, 1],
                [4, 0, 1],
            ],
            [
                [0, 0, 1],
                [0, 50, 1],
                [60, 50, 1],
            ],
            Array.from({ length: 30 }, (_, i) => [
                i * 3,
                8 * Math.sin(i * 0.55),
                1,
            ]),
            Array.from({ length: 40 }, (_, i) => [
                50 * Math.cos(i * 0.09),
                50 * Math.sin(i * 0.09),
                1,
            ]),
        ];
        for (const points of cases)
            expect(recognizeHeldShape(points, 1)).toBeUndefined();
    });
    it("rearms on movement, tolerates pen jitter and cancels on release", () => {
        vi.useFakeTimers();
        try {
            const fired = vi.fn();
            const hold = holdToShape(fired);
            hold.move({ clientX: 0, clientY: 0 });
            vi.advanceTimersByTime(400);
            hold.move({ clientX: 40, clientY: 0 });
            vi.advanceTimersByTime(400);
            hold.move({ clientX: 42, clientY: 1 });
            expect(fired).not.toHaveBeenCalled();
            vi.advanceTimersByTime(100);
            expect(fired).toHaveBeenCalledTimes(1);
            hold.move({ clientX: 80, clientY: 0 });
            hold.clear();
            vi.advanceTimersByTime(800);
            expect(fired).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });
});
