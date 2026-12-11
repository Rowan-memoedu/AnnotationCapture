import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ResultClipboardStatus } from "../../lib/annotation";

export type ClipboardPort = {
    readDigest: () => Promise<string>;
    writeText: (text: string) => Promise<void>;
};

export function clipboardDigest(text: string) {
    return createHash("sha256")
        .update(text.replaceAll("\r\n", "\n"))
        .digest("hex");
}

export class ResultClipboard {
    private queue = Promise.resolve();

    constructor(private port: ClipboardPort) {}

    copy(text: string) {
        const task = this.queue.then(() => this.write(text));
        this.queue = task.then(
            () => {},
            () => {},
        );
        return task;
    }

    async matching(results: { id: string; latex: string }[]) {
        if (!results.length) return { available: true, confirmedIds: [] };
        const digest = await this.port.readDigest().catch(() => null);
        return {
            available: digest !== null,
            confirmedIds: digest
                ? results
                      .filter(({ latex }) => clipboardDigest(latex) === digest)
                      .map(({ id }) => id)
                : [],
        };
    }

    private async write(text: string): Promise<ResultClipboardStatus> {
        const digest = clipboardDigest(text);
        for (const wait of [0, 35, 90, 180, 350]) {
            if (wait) await delay(wait);
            try {
                await this.port.writeText(text);
                // Let clipboard listeners settle before confirming the text.
                await delay(45);
                if ((await this.port.readDigest()) === digest) return "copied";
            } catch {
                // Other applications can temporarily hold the system clipboard.
            }
        }
        return "unavailable";
    }
}
