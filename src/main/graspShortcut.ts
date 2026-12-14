import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export function watchGraspWindow(
    helper: string,
    update: (foreground: boolean) => void,
) {
    const child = spawn(helper, ["--watch-grasp"], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
    });
    const lines = createInterface({ input: child.stdout });
    let stopped = false;
    function stop() {
        if (stopped) return;
        stopped = true;
        lines.close();
        child.kill();
    }
    function failed() {
        if (stopped) return;
        stop();
        // Keep the normal desktop/extension route if the watcher exits.
        update(false);
    }
    child.on("error", failed);
    child.on("exit", failed);
    child.stdin.on("error", failed);
    lines.on("error", failed);
    lines.on("line", (line) => {
        if (!stopped && (line === "1" || line === "0")) update(line === "1");
    });
    return stop;
}

// The global shortcut was registered successfully before starting the watcher.
export function yieldGraspShortcut(
    release: () => void,
    restore: () => boolean,
    conflict: (occupied: boolean) => void,
) {
    let registered = true;
    let occupied = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    function update(foreground: boolean) {
        clearTimeout(retry);
        if (foreground) {
            if (registered) release();
            registered = false;
        } else if (!registered) {
            registered = restore();
            if (!registered) retry = setTimeout(() => update(false), 1500);
            if (occupied !== !registered) {
                occupied = !registered;
                conflict(occupied);
            }
        }
    }
    return { update, dispose: () => clearTimeout(retry) };
}
