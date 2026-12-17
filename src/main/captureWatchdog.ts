export type CaptureStartupPhase = "renderer" | "frame" | "paint";

const normalBudget = { renderer: 8000, frame: 4000, paint: 4000 };
const pressuredBudget = { renderer: 30_000, frame: 12_000, paint: 12_000 };

export function captureMemoryConstrained({
    free,
    swapTotal,
    swapFree,
}: Pick<Electron.SystemMemoryInfo, "free" | "swapTotal" | "swapFree">) {
    return free < 1024 * 1024 || (swapTotal > 0 && swapFree < swapTotal * 0.05);
}

export function watchCaptureStartup(options: {
    constrained: () => boolean;
    retryRenderer?: boolean;
    waiting: () => void;
    expired: (phase: CaptureStartupPhase, constrained: boolean) => void;
}) {
    const started = performance.now();
    let phase: CaptureStartupPhase = "renderer";
    let phaseStarted = started;
    let constrained = options.constrained();
    let timer: NodeJS.Timeout;
    const waiting = setTimeout(options.waiting, 4000);

    function check() {
        constrained ||= options.constrained();
        const budget = constrained
            ? pressuredBudget[phase]
            : phase === "renderer" && options.retryRenderer
              ? 2000
              : normalBudget[phase];
        const remaining = budget - (performance.now() - phaseStarted);
        if (remaining > 0) {
            timer = setTimeout(check, remaining);
        } else {
            clearTimeout(waiting);
            options.expired(phase, constrained);
        }
    }
    check();

    return {
        advance(next: CaptureStartupPhase) {
            if (phase === next) return;
            clearTimeout(timer);
            phase = next;
            phaseStarted = performance.now();
            check();
        },
        stop() {
            clearTimeout(timer);
            clearTimeout(waiting);
        },
        snapshot() {
            return {
                phase,
                elapsedMs: Math.round(performance.now() - started),
            };
        },
    };
}
