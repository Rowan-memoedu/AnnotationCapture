import { spawn } from "node:child_process";
import type { PixelRect } from "../../lib/annotation";

// Give a fast native capture exclusive use of the screen. A slow one must
// leave enough of the frame deadline for a separate desktop capture.
export async function withFrameFallback<T>(
    native: (signal: AbortSignal) => Promise<T>,
    desktop: (signal: AbortSignal) => Promise<T>,
    delayMs = 450,
) {
    const controller = new AbortController();
    const { signal } = controller;
    let start!: () => void;
    const delayed = new Promise<void>((resolve) => {
        start = resolve;
    });
    const timer = setTimeout(start, delayMs);
    try {
        return await Promise.any([
            native(signal).catch((error) => {
                start();
                throw error;
            }),
            delayed.then(() => desktop(signal)),
        ]);
    } catch (error) {
        if (error instanceof AggregateError) throw error.errors[1];
        throw error;
    } finally {
        clearTimeout(timer);
        controller.abort();
    }
}

// Each request returns a little-endian byte count and packed pixels. One frame can be
// in flight per reader. A failed reader is discarded so framing cannot drift.
export function prepareFrameReader(executable: string) {
    const child = spawn(executable, [], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
    });
    let available = true;
    let hasFrame = false;
    let pending:
        | {
              header: Buffer;
              limit: number;
              frame?: Buffer;
              received: number;
              resolve: (frame: Buffer) => void;
              reject: (error: Error) => void;
              timeout: NodeJS.Timeout;
          }
        | undefined;

    function stop() {
        if (!available) return;
        available = false;
        child.kill();
        if (pending) {
            clearTimeout(pending.timeout);
            pending.reject(new Error("Native screen capture unavailable"));
            pending = undefined;
        }
    }
    child.on("error", stop);
    child.on("exit", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.stdout.on("data", (chunk: Buffer) => {
        if (!pending) return stop();
        if (!pending.frame) {
            const n = chunk.copy(pending.header, pending.received);
            pending.received += n;
            if (pending.received < 4) return;
            const size = pending.header.readUInt32LE();
            if (!size || size % 4 || size > pending.limit) return stop();
            pending.frame = Buffer.allocUnsafeSlow(size);
            pending.received = 0;
            chunk = chunk.subarray(n);
        }
        if (chunk.length > pending.frame.length - pending.received)
            return stop();
        chunk.copy(pending.frame, pending.received);
        pending.received += chunk.length;
        if (pending.received === pending.frame.length) {
            clearTimeout(pending.timeout);
            const { frame, resolve } = pending;
            pending = undefined;
            hasFrame = true;
            resolve(frame);
        }
    });
    return {
        get available() {
            return available;
        },
        stop,
        read(rect: PixelRect, timeoutMs?: number, signal?: AbortSignal) {
            signal?.throwIfAborted();
            if (!available || pending)
                return Promise.reject(
                    new Error("Native screen reader is not ready"),
                );
            const { x, y, width, height } = rect;
            return new Promise<Buffer>((resolve, reject) => {
                signal?.addEventListener("abort", stop, { once: true });
                pending = {
                    header: Buffer.alloc(4),
                    limit: width * height * 4,
                    received: 0,
                    resolve,
                    reject,
                    // The first frame may still be waiting for the helper to start.
                    timeout: setTimeout(
                        stop,
                        timeoutMs ?? (hasFrame ? 350 : 1200),
                    ),
                };
                child.stdin.write(`${x} ${y} ${width} ${height}\n`);
            }).finally(() => signal?.removeEventListener("abort", stop));
        },
    };
}
