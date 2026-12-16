import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import {
    prepareFrameReader,
    withFrameFallback,
} from "../../src/main/nativeFrames";
import { unpackPixels } from "../../src/renderer/annotation/unpackPixels";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
afterEach(() => vi.useRealTimers());

function helper() {
    const child = Object.assign(new EventEmitter(), {
        stdin: Object.assign(new EventEmitter(), { write: vi.fn() }),
        stdout: new EventEmitter(),
        kill: vi.fn(),
    });
    vi.mocked(spawn).mockReturnValue(child as unknown as ChildProcess);
    return { child, reader: prepareFrameReader("ScreenFrame.exe") };
}
const rect = { x: 0, y: 0, width: 1, height: 1 };

it("allows the first frame to start slowly and discards a stalled warm reader", async () => {
    vi.useFakeTimers();
    const { child, reader } = helper();
    const firstFrame = reader.read(rect);
    const pixel = Buffer.from([1, 2, 3, 255]);
    await vi.advanceTimersByTimeAsync(500);
    child.stdout.emit("data", Buffer.from([4, 0]));
    child.stdout.emit("data", Buffer.from([0, 0, 1]));
    child.stdout.emit("data", pixel.subarray(1));
    await expect(firstFrame).resolves.toEqual(pixel);

    const stalledFrame = expect(reader.read(rect)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(350);
    await stalledFrame;
    expect(reader.available).toBe(false);
    expect(child.kill).toHaveBeenCalledOnce();
});

it.each([0, 3, 8, 0xffffffff])(
    "rejects invalid frame length %i before allocation",
    async (length) => {
        const { child, reader } = helper();
        const read = reader.read(rect);
        const header = Buffer.alloc(4);
        header.writeUInt32LE(length);
        child.stdout.emit("data", header);
        await expect(read).rejects.toThrow();
        expect(reader.available).toBe(false);
    },
);

it("restores opaque pixels, including runs crossing a row or 255 pixels", () => {
    const raw = Uint8Array.from([1, 2, 3, 254, 1, 2, 3, 1, 4, 5, 6, 255]);
    expect(unpackPixels(raw, 258)).toEqual(
        Uint8ClampedArray.from([
            ...Array(257).fill([1, 2, 3, 255]).flat(),
            4,
            5,
            6,
            255,
        ]),
    );
    expect(() => unpackPixels(raw, 259)).toThrow();
    expect(() => unpackPixels(raw, 257)).toThrow();
});

it("avoids the fallback and keeps a fast reader reusable", async () => {
    vi.useFakeTimers();
    const { child, reader } = helper();
    const desktop = vi.fn();
    const read = withFrameFallback(
        (signal) => reader.read(rect, undefined, signal),
        desktop,
    );
    child.stdout.emit("data", Buffer.from([4, 0, 0, 0, 11, 22, 33, 255]));
    await expect(read).resolves.toEqual(Buffer.from([11, 22, 33, 255]));
    await vi.advanceTimersByTimeAsync(1000);
    expect(desktop).not.toHaveBeenCalled();
    expect(reader.available).toBe(true);
});

it("uses a complete fallback frame without waiting for a stalled helper", async () => {
    vi.useFakeTimers();
    const { child, reader } = helper();
    const desktop = vi.fn(async () => Buffer.from("desktop"));
    const result = withFrameFallback(
        (signal) => reader.read(rect, undefined, signal),
        desktop,
    );
    await vi.advanceTimersByTimeAsync(449);
    expect(desktop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual(Buffer.from("desktop"));
    expect(child.kill).toHaveBeenCalledOnce();
});

it("allows late native success after a failed fallback and reports a double failure", async () => {
    vi.useFakeTimers();
    const desktop = vi.fn(async () => {
        throw Error("desktop failed");
    });
    const read = withFrameFallback(
        () =>
            new Promise((resolve) => setTimeout(() => resolve("native"), 600)),
        desktop,
    );
    await vi.advanceTimersByTimeAsync(600);
    await expect(read).resolves.toBe("native");
    expect(desktop).toHaveBeenCalledOnce();
    await expect(
        withFrameFallback(async () => {
            throw Error("helper failed");
        }, desktop),
    ).rejects.toThrow("desktop failed");
});
