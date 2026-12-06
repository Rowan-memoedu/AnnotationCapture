import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ResultClipboardStatus } from "../../lib/annotation";

type ClipboardSnapshot = { revision: string; digest: string };

export type ClipboardPort = {
    revision: () => Promise<string>;
    snapshot: () => Promise<ClipboardSnapshot>;
    writeText: (text: string) => Promise<void>;
};

export type ClipboardReservation = {
    sequence: number;
    revision: Promise<string | null>;
};

export function clipboardDigest(text: string) {
    return createHash("sha256")
        .update(text.replaceAll("\r\n", "\n"))
        .digest("hex");
}

export class ResultClipboard {
    private sequence = 0;
    private queue = Promise.resolve();
    private lastWrite?: { sequence: number; before: string; after: string };

    constructor(private port: ClipboardPort) {}

    reserve(): ClipboardReservation {
        return {
            sequence: ++this.sequence,
            revision: this.port.revision().catch(() => null),
        };
    }

    deliver(text: string, reservation: ClipboardReservation) {
        return this.enqueue(text, reservation);
    }

    copy(text: string) {
        return this.enqueue(text, this.reserve(), true);
    }

    async matching(results: { id: string; latex: string }[]) {
        if (!results.length) return { available: true, confirmedIds: [] };
        const snapshot = await this.port.snapshot().catch(() => null);
        return {
            available: !!snapshot,
            confirmedIds: snapshot
                ? results
                      .filter(
                          ({ latex }) =>
                              clipboardDigest(latex) === snapshot.digest,
                      )
                      .map(({ id }) => id)
                : [],
        };
    }

    private enqueue(
        text: string,
        reservation: ClipboardReservation,
        manual = false,
    ) {
        const task = this.queue.then(() =>
            this.write(text, reservation, manual),
        );
        this.queue = task.then(
            () => {},
            () => {},
        );
        return task;
    }

    private async write(
        text: string,
        reservation: ClipboardReservation,
        manual: boolean,
    ): Promise<ResultClipboardStatus> {
        const digest = clipboardDigest(text);
        let baseline = await reservation.revision;
        const current = () => reservation.sequence === this.sequence;
        let attempted = false;
        for (const wait of [0, 35, 90, 180]) {
            if (wait) await delay(wait);
            if (!current()) return "superseded";
            const before = await this.port.snapshot().catch(() => null);
            if (!current()) return "superseded";
            if (attempted && before?.digest === digest) return "copied";
            const lastWrite = this.lastWrite;
            if (
                lastWrite &&
                lastWrite.sequence < reservation.sequence &&
                lastWrite.before === baseline &&
                lastWrite.after === before?.revision
            ) {
                baseline = lastWrite.after;
            }
            if (!manual || attempted) {
                if (!baseline) return "unavailable";
                if (!before) continue;
                if (before.revision !== baseline) return "changed";
            }
            attempted = true;
            try {
                await this.port.writeText(text);
            } catch {
                // Other applications can temporarily hold the system clipboard.
            }
            const after = await this.port.snapshot().catch(() => null);
            if (
                after?.digest === digest &&
                before &&
                before.revision !== after.revision
            )
                this.lastWrite = {
                    sequence: reservation.sequence,
                    before: before.revision,
                    after: after.revision,
                };
            if (!current()) return "superseded";
            if (after?.digest === digest) {
                // Verify again after clipboard listeners have seen the new data.
                await delay(45);
                const confirmed = await this.port.snapshot().catch(() => null);
                if (!current()) return "superseded";
                if (confirmed?.digest === digest) return "copied";
                if (confirmed && confirmed.revision !== after.revision)
                    return "changed";
            } else if (after && before && after.revision !== before.revision) {
                return "changed";
            }
        }
        return "unavailable";
    }
}
