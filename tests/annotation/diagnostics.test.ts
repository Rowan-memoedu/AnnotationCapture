import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { compactDecrypt, exportSPKI, generateKeyPair } from "jose";
import { afterEach, expect, test, vi } from "vitest";
import type { DiagnosticConsent } from "../../lib/annotation";
import { encryptRecognitionDiagnostic } from "../../src/browser/diagnostic-encryption.js";
import {
    recognitionDiagnostic,
    recognitionLog,
} from "../../src/browser/recognition-feedback.js";
import { DiagnosticOutbox } from "../../src/main/annotationDiagnostics";

const { publicKey, privateKey } = await generateKeyPair("RSA-OAEP-256", {
    modulusLength: 3072,
    extractable: true,
});
const recipient = await exportSPKI(publicKey);

test("browser recognition logs only contain the actual selection and authorized result", async () => {
    const selection = {
        png: "data:image/png;base64,ink-only",
        scope: "region",
        format: "latex",
        decimalPlaces: 3,
        screen: false,
        previewVisible: true,
        page: "private page",
        context: { question: "private question" },
    };
    const record = {
        ...recognitionLog(selection, "submit"),
        owner: "private identity",
        consent: "private consent",
        output: { text: "synthetic expression" },
        version: "fixture",
        outcome: "filled",
    };
    const id = randomUUID();
    const data = await recognitionDiagnostic(record, id, "feedback");
    const encrypted = await encryptRecognitionDiagnostic(data, recipient);
    const { plaintext, protectedHeader } = await compactDecrypt(
        encrypted,
        privateKey,
    );
    expect(protectedHeader).toEqual({
        alg: "RSA-OAEP-256",
        enc: "A256GCM",
        cty: "application/gzip",
    });
    const parsed = JSON.parse(gunzipSync(plaintext).toString());
    expect(parsed.payload.backgroundIncluded).toBe(false);
    expect(JSON.parse(parsed.payload.input).png).toBe(selection.png);
    expect(JSON.stringify(parsed)).not.toContain("private");
    const background = recognitionLog(
        {
            ...selection,
            screen: true,
            png: "data:image/png;base64,selected-background",
        },
        "recognize",
    );
    const omitted = await recognitionDiagnostic(
        { ...background, output: { text: "result" } },
        id,
        "feedback",
        { image: false, result: false },
    );
    expect(omitted.payload.backgroundIncluded).toBe(true);
    expect(omitted.payload.input).toBeUndefined();
    expect(omitted.payload.output).toBeUndefined();
});
const created: Array<{ directory: string; outbox: DiagnosticOutbox }> = [];

async function setup(
    consent: DiagnosticConsent,
    upload: ConstructorParameters<typeof DiagnosticOutbox>[0]["upload"],
) {
    const directory = await mkdtemp(
        join(tmpdir(), "annotation-diagnostic-test-"),
    );
    const outbox = new DiagnosticOutbox({
        directory,
        consent: () => consent,
        publicKey: recipient,
        upload,
        changed: () => {},
        version: "fixture",
    });
    created.push({ directory, outbox });
    return { directory, outbox };
}

afterEach(async () => {
    for (const { directory, outbox } of created.splice(0)) {
        await outbox.stop();
        await rm(directory, { recursive: true, force: true });
    }
});

test("takes only enabled diagnostic categories and sends authenticated ciphertext", async () => {
    const upload = vi.fn(async (id: string, body: Uint8Array<ArrayBuffer>) => {
        expect(Buffer.from(body).toString()).not.toContain("synthetic formula");
        const { plaintext } = await compactDecrypt(body, privateKey);
        expect(JSON.parse(gunzipSync(plaintext).toString())).toMatchObject({
            id,
            version: "fixture",
            category: "recognition",
            event: "recognize",
            payload: { latex: "synthetic formula" },
        });
        return id;
    });
    const { outbox } = await setup({ recognition: randomUUID() }, upload);
    expect(outbox.event("screenshots")).toBeUndefined();
    outbox.event("recognition")?.("recognize", { latex: "synthetic formula" });
    await vi.waitFor(() => expect(outbox.public().lastUploaded).toBeTruthy());
    expect(upload).toHaveBeenCalledTimes(1);
    expect(outbox.public().pending).toBe(0);
});

test("revocation invalidates in-flight collection and discards encrypted queued records", async () => {
    const consent = { logs: randomUUID() } as DiagnosticConsent;
    const upload = vi.fn(async () => {
        throw new Error("fixture offline");
    });
    const { directory, outbox } = await setup(consent, upload);
    outbox.event("logs")?.("fixture", {});
    const previouslyConsented = outbox.event("logs");
    await vi.waitFor(() => expect(outbox.public().state).toBe("paused"));
    expect(await readdir(directory)).toHaveLength(1);
    consent.logs = randomUUID();
    outbox.preferencesChanged();
    previouslyConsented?.("out-of-scope", {});
    await vi.waitFor(async () => expect(await readdir(directory)).toEqual([]));
    expect(upload).toHaveBeenCalledTimes(1);
});

test("records recognition HTTP failures without serializing authorization headers", async () => {
    const received = vi.fn();
    const { outbox } = await setup(
        { recognition: randomUUID() },
        async (id, body) => {
            const { plaintext } = await compactDecrypt(body, privateKey);
            received(JSON.parse(gunzipSync(plaintext).toString()));
            return id;
        },
    );
    const gateway = vi.fn(
        async () => new Response('{"error":"unreadable"}', { status: 422 }),
    );
    const response = await outbox.recognition(
        gateway,
        "https://fixture.invalid/recognize",
        {
            body: '{"png":"synthetic-input"}',
            headers: { Authorization: "Bearer fixture-session" },
        },
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "unreadable" });
    await vi.waitFor(() => expect(received).toHaveBeenCalled());
    const report = received.mock.calls[0][0];
    expect(report.payload).toMatchObject({
        input: '{"png":"synthetic-input"}',
        output: '{"error":"unreadable"}',
        status: 422,
    });
    expect(JSON.stringify(report)).not.toContain("fixture-session");
});
