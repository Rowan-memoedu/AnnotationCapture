import { randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { compactDecrypt, exportSPKI, generateKeyPair } from "jose";
import { expect, test, vi } from "vitest";
import { encryptRecognitionDiagnostic } from "../../src/browser/diagnostic-encryption.js";
import {
    recognitionDiagnostic,
    recognitionLog,
} from "../../src/browser/recognition-feedback.js";
import { ManualRecognitionFeedback } from "../../src/main/manualRecognitionFeedback";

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
    const echo = await recognitionDiagnostic(
        {
            ...record,
            protectedContent: true,
            output: { text: "synthetic question echo" },
        },
        id,
        "feedback",
        { image: true, result: true },
    );
    expect(echo.payload.output).toBeUndefined();
    expect(JSON.stringify(echo)).not.toContain("synthetic question echo");
});
test("desktop feedback only sends a confirmed recognition and omits question context and response text", async () => {
    const received = vi.fn();
    let owner = "fixture";
    const upload = vi.fn(async (id: string, body: Uint8Array<ArrayBuffer>) => {
        const { plaintext } = await compactDecrypt(body, privateKey);
        received(JSON.parse(gunzipSync(plaintext).toString()));
        return id;
    });
    const feedback = new ManualRecognitionFeedback({
        publicKey: recipient,
        version: "fixture",
        owner: () => owner,
        upload,
        changed: () => {},
    });
    const gateway = vi.fn(
        async () => new Response('{"error":"unreadable"}', { status: 422 }),
    );
    const response = await feedback.recognition(
        gateway,
        "https://fixture.invalid/answer-fields",
        {
            body: '{"png":"data:image/png;base64,synthetic-input","context":{"question":"synthetic question"}}',
            headers: { Authorization: "Bearer fixture-session" },
        },
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "unreadable" });
    expect(upload).not.toHaveBeenCalled();
    const preview = feedback.preview()!;
    owner = "different";
    await expect(feedback.send(preview.id, true)).rejects.toThrow();
    owner = "fixture";
    await feedback.send(preview.id, true);
    const report = received.mock.calls[0][0];
    expect(report.payload).toMatchObject({
        input: '{"png":"data:image/png;base64,synthetic-input"}',
        status: 422,
        mode: "feedback",
    });
    expect(JSON.stringify(report)).not.toContain("fixture-session");
    expect(JSON.stringify(report)).not.toContain("synthetic question");
    expect(report.payload.output).toBeUndefined();
    expect(feedback.preview()).toBeNull();
    expect(upload).toHaveBeenCalledTimes(1);
});
