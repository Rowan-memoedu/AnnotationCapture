import { afterEach, expect, it, vi } from "vitest";
import {
    captureMemoryConstrained,
    watchCaptureStartup,
} from "../../src/main/captureWatchdog";

afterEach(() => vi.useRealTimers());

it("allows one early renderer replacement without shortening the recovery or low-memory budget", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const expired = vi.fn();
    for (const [retryRenderer, constrained, budget] of [
        [true, false, 2000],
        [false, false, 8000],
        [true, true, 30_000],
    ] as const) {
        const watch = watchCaptureStartup({
            constrained: () => constrained,
            retryRenderer,
            waiting: vi.fn(),
            expired,
        });
        vi.advanceTimersByTime(budget - 1);
        expect(expired).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(expired).toHaveBeenCalledWith("renderer", constrained);
        expired.mockClear();
        watch.stop();
    }
});

it("recognizes low physical memory or Windows paging headroom", () => {
    expect(
        captureMemoryConstrained({ free: 615_000, swapTotal: 0, swapFree: 0 }),
    ).toBe(true);
    expect(
        captureMemoryConstrained({
            free: 3_000_000,
            swapTotal: 70_000_000,
            swapFree: 1_400_000,
        }),
    ).toBe(true);
    expect(
        captureMemoryConstrained({
            free: 3_000_000,
            swapTotal: 70_000_000,
            swapFree: 9_000_000,
        }),
    ).toBe(false);
});

it("extends a pending renderer when memory pressure arrives and stops waiting after success", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const constrained = vi.fn(() => false);
    const waiting = vi.fn();
    const expired = vi.fn();
    const watch = watchCaptureStartup({ constrained, waiting, expired });
    vi.advanceTimersByTime(4000);
    expect(waiting).toHaveBeenCalledOnce();

    constrained.mockReturnValue(true);
    vi.advanceTimersByTime(4000);
    expect(expired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    watch.advance("frame");
    vi.advanceTimersByTime(5000);
    expect(expired).not.toHaveBeenCalled();
    watch.advance("paint");
    watch.stop();
    vi.advanceTimersByTime(30_000);
    expect(expired).not.toHaveBeenCalled();
});

it("reports the stuck stage and keeps deadline handling bounded", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const expired = vi.fn();
    const watch = watchCaptureStartup({
        constrained: () => false,
        waiting: vi.fn(),
        expired,
    });
    vi.advanceTimersByTime(6500);
    watch.advance("frame");
    vi.advanceTimersByTime(3999);
    expect(expired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(expired).toHaveBeenCalledWith("frame", false);
    expect(watch.snapshot()).toEqual({ phase: "frame", elapsedMs: 10_500 });
});
