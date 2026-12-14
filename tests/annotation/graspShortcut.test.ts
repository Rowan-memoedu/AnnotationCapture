import { afterEach, expect, it, vi } from "vitest";
import { yieldGraspShortcut } from "../../src/main/graspShortcut";

afterEach(() => vi.useRealTimers());

it("yields only once per site visit and restores on tab or window changes", () => {
    const release = vi.fn();
    const restore = vi.fn(() => true);
    const conflict = vi.fn();
    const priority = yieldGraspShortcut(release, restore, conflict);
    priority.update(false);
    priority.update(true);
    priority.update(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(restore).not.toHaveBeenCalled();
    priority.update(false);
    priority.update(false);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(conflict).not.toHaveBeenCalled();
});

it("retries collisions without stealing a key after another switch or disposal", () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const restore = vi.fn(() => false);
    const conflict = vi.fn();
    const priority = yieldGraspShortcut(release, restore, conflict);
    priority.update(true);
    priority.update(false);
    vi.advanceTimersByTime(1500);
    expect(restore).toHaveBeenCalledTimes(2);
    expect(conflict.mock.calls).toEqual([[true]]);
    priority.update(true);
    vi.advanceTimersByTime(3000);
    expect(restore).toHaveBeenCalledTimes(2);
    restore.mockReturnValueOnce(true);
    priority.update(false);
    expect(conflict.mock.calls).toEqual([[true], [false]]);
    priority.update(true);
    priority.update(false);
    priority.dispose();
    vi.advanceTimersByTime(3000);
    expect(restore).toHaveBeenCalledTimes(4);
});
