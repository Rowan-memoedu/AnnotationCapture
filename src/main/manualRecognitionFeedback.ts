import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { CompactEncrypt, importSPKI } from "jose";
import type {
    DiagnosticStatus,
    ManualDiagnosticPreview,
} from "../../lib/annotation";

const compress = promisify(gzip);
type Report = ManualDiagnosticPreview & { owner: string; at: string };

// Keep the latest requested recognition for manual review in memory only.
// Never open the historical encrypted outbox or retry in the background.
export class ManualRecognitionFeedback {
    private report?: Report;
    private generation = 0;
    private upload?: AbortController;
    private expiry?: ReturnType<typeof setTimeout>;
    private retry?: {
        reportId: string;
        image: boolean;
        id: string;
        body: Uint8Array<ArrayBuffer>;
    };
    private status: DiagnosticStatus = { pending: 0, state: "idle" };

    constructor(
        private options: {
            version: string;
            publicKey: string;
            owner: () => string | undefined;
            upload: (
                id: string,
                body: Uint8Array<ArrayBuffer>,
                signal: AbortSignal,
            ) => Promise<string>;
            changed: () => void;
        },
    ) {}

    public(): DiagnosticStatus {
        return { ...this.status };
    }

    clear() {
        this.generation++;
        this.report = undefined;
        this.retry = undefined;
        clearTimeout(this.expiry);
        this.upload?.abort();
        this.status = { pending: 0, state: "idle" };
    }

    preview(): ManualDiagnosticPreview | null {
        const report = this.report;
        if (!report || report.owner !== this.options.owner()) return null;
        const { owner: _owner, at: _at, ...preview } = report;
        return preview;
    }

    async recognition(
        request: (url: string, init: RequestInit) => Promise<Response>,
        url: string,
        init: RequestInit,
    ) {
        const operation = /\/(recognize|answer-fields)$/.exec(url)?.[1];
        const owner = this.options.owner();
        let input: { png?: string; formulaMode?: string };
        try {
            input = typeof init.body === "string" ? JSON.parse(init.body) : {};
        } catch {
            return request(url, init);
        }
        if (
            !operation ||
            !owner ||
            ![undefined, "shared"].includes(input.formulaMode)
        )
            return request(url, init);
        const generation = ++this.generation;
        this.report = undefined;
        this.retry = undefined;
        clearTimeout(this.expiry);
        const start = performance.now();
        const finish = (status: number, outcome: "ready" | "error") => {
            if (
                generation !== this.generation ||
                owner !== this.options.owner()
            )
                return;
            this.report = {
                id: randomUUID(),
                owner,
                at: new Date().toISOString(),
                operation,
                png:
                    typeof input.png === "string" &&
                    input.png.startsWith("data:image/png;base64,")
                        ? input.png
                        : undefined,
                status,
                outcome,
                elapsedMs: Math.round(performance.now() - start),
            };
            this.expiry = setTimeout(
                () => {
                    if (generation === this.generation) this.clear();
                },
                10 * 60 * 1000,
            );
            this.expiry.unref();
            this.options.changed();
        };
        try {
            const response = await request(url, init);
            finish(response.status, response.ok ? "ready" : "error");
            return response;
        } catch (error) {
            finish(0, "error");
            throw error;
        }
    }

    async send(reportId: string, image: boolean) {
        const record = this.report;
        if (
            this.upload ||
            !record ||
            record.id !== reportId ||
            record.owner !== this.options.owner()
        )
            throw Error("Recognition feedback is no longer available");
        if (typeof image !== "boolean")
            throw Error("Invalid feedback selection");
        const controller = new AbortController();
        this.upload = controller;
        this.status = { pending: 0, state: "uploading" };
        this.options.changed();
        try {
            if (
                this.retry?.reportId !== reportId ||
                this.retry.image !== image
            ) {
                const id = randomUUID();
                const { png, operation, status, outcome, elapsedMs, at } =
                    record;
                // Never serialize request context, response text, credentials,
                // or archives. The user may include only the previewed image.
                const payload = {
                    source: "desktop",
                    mode: "feedback",
                    recognitionId: reportId,
                    operation,
                    status,
                    outcome,
                    elapsedMs,
                    ...(image && png ? { input: JSON.stringify({ png }) } : {}),
                };
                const bytes = await compress(
                    Buffer.from(
                        JSON.stringify({
                            schema: 1,
                            id,
                            at,
                            category: "recognition",
                            event: operation,
                            version: this.options.version,
                            payload,
                        }),
                    ),
                );
                const key = await importSPKI(
                    this.options.publicKey,
                    "RSA-OAEP-256",
                );
                const envelope = await new CompactEncrypt(bytes)
                    .setProtectedHeader({
                        alg: "RSA-OAEP-256",
                        enc: "A256GCM",
                        cty: "application/gzip",
                    })
                    .encrypt(key);
                this.retry = {
                    reportId,
                    image,
                    id,
                    body: new Uint8Array(Buffer.from(envelope)),
                };
            }
            controller.signal.throwIfAborted();
            if (this.report !== record || record.owner !== this.options.owner())
                throw Error("Recognition feedback changed");
            const { id, body } = this.retry;
            const receipt = await this.options.upload(
                id,
                body,
                AbortSignal.any([
                    controller.signal,
                    AbortSignal.timeout(120000),
                ]),
            );
            if (receipt !== id) throw Error("Feedback receipt mismatch");
            if (this.report === record) {
                this.report = undefined;
                this.retry = undefined;
                clearTimeout(this.expiry);
            }
            this.status = { pending: 0, state: "idle", lastUploaded: receipt };
            return receipt;
        } catch (error) {
            this.status = { pending: 0, state: "error" };
            throw error;
        } finally {
            this.upload = undefined;
            this.options.changed();
        }
    }
}
