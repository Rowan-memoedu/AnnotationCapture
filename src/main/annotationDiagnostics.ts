import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { CompactEncrypt, importSPKI } from "jose";
import type {
    DiagnosticCategory,
    DiagnosticConsent,
    DiagnosticStatus,
} from "../../lib/annotation";
import { atomicWrite } from "./annotationArchive";

const compress = promisify(gzip);
const maxRecordBytes = 96 * 1024 * 1024;
const localLifetimeMs = 30 * 24 * 60 * 60 * 1000;
const filename =
    /^(annotations|screenshots|recognition|logs)\.([0-9a-f-]{36})\.([0-9a-f-]{36})\.jwe$/;

// Only the public key is distributed. The owner retains the decryption key.
export const diagnosticsPublicKey = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAsbMdHpkIRUGGHDKXQMei
OfR6VgDkt8T6PETyvkSnY683L5ocm+Bw05vGL0/mL5KJt0Xd3kM50zUeY/9vkKLP
xIXjRNGtcMxoaN0JLlr+/H7N3njoQqZnjEpYVB+7UefSZw5LIn2PvVvIkqTO0ypH
5pZQKW2AjNTWEWLSXPibzrqRiXxNK5n2xKS0B0GbC6a0PiD667sY5wlk37Cdy2RU
kAWpr68eytmNG+akXJc6BgQ6DNFdTQtqWPjSlkjwgfwDnkU/f6vgWu9fQaSuiL1h
edF6gSsh3iMf4KviH0I3p62+op+lrOSyqnZTEawr4sISo0Igtm6x3MtsXAL2gRz9
bAvY6OTilFidszZvAIn+GenFKGs8wN+X38qO47gbHGDCVLYJelF7rxm+KYK7kCfa
JIygmA2WWUJ8v89NFGN/98mNaIC/onz2PsoSDhtruGSiAz8AyH1yPsYRapByhj3b
LPFBsPm8rPthnXxZNuMJuLmRYm2EwEbG9RJUXY5BxrudAgMBAAE=
-----END PUBLIC KEY-----`;

export class DiagnosticOutbox {
    private status: DiagnosticStatus = { pending: 0, state: "idle" };
    private encrypting = Promise.resolve();
    private upload?: AbortController;
    private draining = false;
    private retryAt = 0;
    private timer?: ReturnType<typeof setInterval>;
    private writeFailed = false;
    private writesPending = 0;
    private stopped = false;
    private key?: ReturnType<typeof importSPKI>;

    constructor(
        private options: {
            directory: string;
            version: string;
            publicKey: string;
            consent: () => DiagnosticConsent;
            upload: (
                id: string,
                data: Uint8Array<ArrayBuffer>,
                signal: AbortSignal,
            ) => Promise<string>;
            changed: () => void;
        },
    ) {}

    start() {
        this.timer ??= setInterval(() => void this.flush(), 15_000);
        this.timer.unref();
        void this.flush();
    }

    stop() {
        this.stopped = true;
        clearInterval(this.timer);
        this.timer = undefined;
        this.upload?.abort();
        return this.encrypting;
    }

    pendingWrites() {
        return this.writesPending > 0;
    }

    public(): DiagnosticStatus {
        return { ...this.status };
    }

    preferencesChanged() {
        this.upload?.abort();
        this.retryAt = 0;
        void this.flush();
    }

    async recognition(
        request: (url: string, init: RequestInit) => Promise<Response>,
        url: string,
        init: RequestInit,
    ) {
        const operation = /\/(recognize|whitespace|answer-fields)$/.exec(
            url,
        )?.[1];
        const record = operation && this.event("recognition");
        if (!record) return request(url, init);
        const started = performance.now();
        const input = typeof init.body === "string" ? init.body : undefined;
        try {
            const response = await request(url, init);
            const elapsedMs = Math.round(performance.now() - started);
            const result = response.clone();
            void result.text().then(
                (output) =>
                    record(operation, {
                        input,
                        output,
                        status: result.status,
                        elapsedMs,
                    }),
                () =>
                    record(operation, {
                        input,
                        status: result.status,
                        elapsedMs,
                        error: "response-unavailable",
                    }),
            );
            return response;
        } catch (error) {
            record(operation, {
                input,
                elapsedMs: Math.round(performance.now() - started),
                error: init.signal?.aborted ? "aborted" : "request-failed",
            });
            throw error;
        }
    }

    event(category: DiagnosticCategory) {
        const epoch = this.options.consent()[category];
        if (!epoch) return undefined;
        const id = randomUUID();
        const at = new Date().toISOString();
        return (event: string, payload: unknown) => {
            if (this.stopped || this.options.consent()[category] !== epoch)
                return;
            const write = async () => {
                if (this.options.consent()[category] !== epoch) return;
                const bytes = Buffer.from(
                    JSON.stringify({
                        schema: 1,
                        id,
                        at,
                        category,
                        event,
                        version: this.options.version,
                        payload,
                    }),
                );
                const compressed = await compress(bytes);
                this.key ??= importSPKI(this.options.publicKey, "RSA-OAEP-256");
                const data = await new CompactEncrypt(compressed)
                    .setProtectedHeader({
                        alg: "RSA-OAEP-256",
                        enc: "A256GCM",
                        cty: "application/gzip",
                    })
                    .encrypt(await this.key);
                if (data.length > maxRecordBytes)
                    throw new Error("Diagnostic record too large");
                if (this.options.consent()[category] !== epoch) return;
                await mkdir(this.options.directory, {
                    recursive: true,
                    mode: 0o700,
                });
                await atomicWrite(
                    join(
                        this.options.directory,
                        `${category}.${epoch}.${id}.jwe`,
                    ),
                    Buffer.from(data),
                );
            };
            this.writesPending++;
            this.encrypting = this.encrypting
                .then(write)
                .catch(() => {
                    this.writeFailed = true;
                    this.setStatus({ state: "error" });
                })
                .finally(() => this.writesPending--);
            void this.encrypting.then(() => this.flush());
        };
    }

    async flush() {
        if (this.stopped || this.draining) return;
        this.draining = true;
        try {
            const names = await readdir(this.options.directory).catch(
                (error: NodeJS.ErrnoException) => {
                    if (error.code === "ENOENT") return [];
                    throw error;
                },
            );
            const pending: Array<{
                path: string;
                id: string;
                category: DiagnosticCategory;
                epoch: string;
            }> = [];
            for (const name of names) {
                const match = filename.exec(name);
                if (!match) continue;
                const [, kind, epoch, id] = match;
                const category = kind as DiagnosticCategory;
                const path = join(this.options.directory, name);
                const file = await stat(path);
                if (
                    this.options.consent()[category] !== epoch ||
                    file.mtimeMs < Date.now() - localLifetimeMs
                ) {
                    await unlink(path);
                } else {
                    pending.push({ path, id, category, epoch });
                }
            }
            this.setStatus({ pending: pending.length });
            if (Date.now() < this.retryAt) return;
            for (const { path, id, category, epoch } of pending) {
                if (this.stopped || this.options.consent()[category] !== epoch)
                    break;
                const controller = new AbortController();
                this.upload = controller;
                this.setStatus({ state: "uploading" });
                try {
                    const data = new Uint8Array(await readFile(path));
                    controller.signal.throwIfAborted();
                    const receipt = await this.options.upload(
                        id,
                        data,
                        AbortSignal.any([
                            controller.signal,
                            AbortSignal.timeout(120_000),
                        ]),
                    );
                    await unlink(path);
                    this.setStatus({
                        pending: this.status.pending - 1,
                        lastUploaded: receipt,
                    });
                } catch {
                    if (!controller.signal.aborted) {
                        this.retryAt = Date.now() + 60_000;
                        this.setStatus({ state: "paused" });
                        return;
                    }
                    break;
                } finally {
                    this.upload = undefined;
                }
            }
            this.setStatus({ state: this.writeFailed ? "error" : "idle" });
        } catch {
            this.setStatus({ state: "error" });
        } finally {
            this.draining = false;
        }
    }

    private setStatus(next: Partial<DiagnosticStatus>) {
        const update = { ...this.status, ...next };
        if (
            update.state !== this.status.state ||
            update.pending !== this.status.pending ||
            update.lastUploaded !== this.status.lastUploaded
        ) {
            this.status = update;
            this.options.changed();
        }
    }
}
