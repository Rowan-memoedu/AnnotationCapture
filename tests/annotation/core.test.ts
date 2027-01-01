import { randomUUID } from "node:crypto";
import {
    mkdir,
    mkdtemp,
    readdir,
    readFile,
    symlink,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
    type CaptureInput,
    inkBounds,
    type OutputFormat,
    selectedRect,
} from "../../lib/annotation";
import { ArchiveStore } from "../../src/main/annotationArchive";
import { FormulaJobs } from "../../src/main/formulaJobs";
import {
    deepSeekProvider,
    type FormulaProvider,
    normalizeLatex,
    normalizeOutput,
} from "../../src/main/formulaProvider";
import {
    type ClipboardPort,
    clipboardDigest,
    ResultClipboard,
} from "../../src/main/resultClipboard";
import { captureResultAnswers } from "../../src/main/webAnswerFormats";

describe("OCR output formats", () => {
    it("formats automatic detection without changing the transcription", () => {
        expect(normalizeOutput("x^2+1", "auto", "formula")).toBe("$x^2+1$");
        expect(normalizeOutput("Hello", "auto", "text")).toBe("Hello");
        expect(normalizeOutput("# Heading\n- Item", "auto", "markdown")).toBe(
            "# Heading\n- Item",
        );
        expect(() => normalizeOutput("x", "auto")).toThrow();
    });
    it("wraps display math exactly once without changing symbols", () => {
        expect(normalizeOutput("$$\n\\frac{X+x}{2}\n$$", "markdown")).toBe(
            "$$\n\\frac{X+x}{2}\n$$",
        );
        expect(normalizeOutput("x^2+1", "latex")).toBe("x^2+1");
    });
    it("keeps Mermaid labels and arrow direction in one code block", () => {
        const code = 'flowchart LR\n  a["A"] --> b["B"]';
        expect(
            normalizeOutput(`\`\`\`mermaid\n${code}\n\`\`\``, "mermaid"),
        ).toBe(`\`\`\`mermaid\n${code}\n\`\`\``);
        expect(() => normalizeOutput("UNREADABLE", "mermaid")).toThrow();
        expect(() =>
            normalizeOutput("Here is your diagram", "mermaid"),
        ).toThrow();
    });
});

function png(width = 4, height = 4) {
    function chunk(type: string, data: Buffer) {
        const body = Buffer.concat([Buffer.from(type), data]);
        let crc = 0xffffffff;
        for (const b of body) {
            crc ^= b;
            for (let k = 0; k < 8; k++)
                crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
        const header = Buffer.alloc(4);
        header.writeUInt32BE(data.length);
        const tail = Buffer.alloc(4);
        tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
        return Buffer.concat([header, body, tail]);
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 6;
    const data = Buffer.alloc((width * 4 + 1) * height, 255);
    for (let i = 0; i < height; i++) data[i * (width * 4 + 1)] = 0;
    return `data:image/png;base64,${Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(data)), chunk("IEND", Buffer.alloc(0))]).toString("base64")}`;
}
async function fixture() {
    const root = await mkdtemp(join(tmpdir(), "archive-test-"));
    const archive = new ArchiveStore(() => root);
    const input: CaptureInput = {
        id: randomUUID(),
        png: png(),
        capturedAt: "2026-10-27T09:20:00+08:00",
        rect: { x: 10, y: 20, width: 4, height: 4 },
        screenId: 7,
    };
    return { root, archive, input };
}

describe("archive correctness", () => {
    it("reads committed local archives newest first after restart", async () => {
        const { root, archive, input } = await fixture();
        const older = await archive.save(input);
        const newer = await archive.save({
            ...input,
            id: randomUUID(),
            capturedAt: "2026-10-28T09:00:00+08:00",
        });
        const day = (await readdir(root)).sort()[0];
        await mkdir(join(root, day, `${randomUUID()}.pending-test`));
        await mkdir(join(root, day, randomUUID()));
        const reopened = new ArchiveStore(() => root);
        const entries = await reopened.history();
        expect(entries.map(({ id }) => id)).toEqual([newer.id, older.id]);
        expect(await reopened.preview(entries[1])).toBe(input.png);
        expect(reopened.records.size).toBe(0);
        await expect(
            reopened.preview({ ...entries[0], day: "../" }),
        ).rejects.toThrow();
        await writeFile(newer.path, "damaged");
        await expect(reopened.preview(entries[0])).rejects.toThrow("校验失败");
        expect(
            await new ArchiveStore(() => join(root, "missing")).history(),
        ).toEqual([]);
    });

    it("skips linked archive directories", async () => {
        const { root, archive, input } = await fixture();
        const record = await archive.save(input);
        const day = (await readdir(root))[0];
        const linked = randomUUID();
        await symlink(
            join(record.path, ".."),
            join(root, day, linked),
            "junction",
        );
        expect((await archive.history()).map(({ id }) => id)).toEqual([
            record.id,
        ]);
        await expect(
            archive.preview({ day, id: linked, capturedAt: input.capturedAt }),
        ).rejects.toThrow();
    });

    it("stores recoverable formula sources in the same atomic archive", async () => {
        const { archive, input } = await fixture();
        const annotations = {
            version: 1,
            canvas: {
                objects: [
                    {
                        acFormula: {
                            latex: "X+x",
                            font: "stix2",
                            source: [
                                {
                                    type: "Path",
                                    path: [
                                        ["M", 1, 2],
                                        ["L", 4, 5],
                                    ],
                                },
                            ],
                        },
                    },
                ],
            },
        };
        const record = await archive.save({ ...input, annotations });
        expect(
            JSON.parse(
                await readFile(
                    join(record.path, "..", "annotations.json"),
                    "utf8",
                ),
            ),
        ).toEqual(annotations);
        expect(() =>
            archive.save({
                ...input,
                id: randomUUID(),
                annotations: { large: "x".repeat(20_000_001) },
            }),
        ).toThrow("批注源数据过大");
    });
    it("commits annotated PNG and metadata atomically and deduplicates repeated finish", async () => {
        const { root, archive, input } = await fixture();
        const records = await Promise.all([
            archive.save(input),
            archive.save(input),
        ]);
        expect(records[0]).toEqual(records[1]);
        expect((await readFile(records[0].path)).toString("base64")).toBe(
            input.png.slice(22),
        );
        expect(await readdir(join(root, "2026-10-27"))).toEqual([input.id]);
        const meta = JSON.parse(
            await readFile(records[0].path.replace(".png", ".json"), "utf8"),
        );
        expect(meta.rect).toEqual(input.rect);
        expect(meta.sha256).toHaveLength(64);
    });
    it("retains full capture when adding a separate formula crop", async () => {
        const { archive, input } = await fixture();
        const record = await archive.save(input);
        const before = await readFile(record.path);
        await archive.formula(record.id, randomUUID(), png(2, 2));
        expect(await readFile(record.path)).toEqual(before);
    });
    it("keeps the exact submission image and a trace tied to its archive", async () => {
        const { archive, input } = await fixture();
        const ink = png(2, 2);
        const record = await archive.save({
            ...input,
            webAnswer: {
                png: ink,
                plainPng: png(2, 2),
                rect: { x: 20, y: 30, width: 2, height: 2 },
                screenId: input.screenId,
                mode: "calculatorCas",
            },
        });
        const dir = join(record.path, "..");
        const tracePath = join(dir, "submission.json");
        const pending = JSON.parse(await readFile(tracePath, "utf8"));
        expect(
            (await readFile(join(dir, "submission-ink.png"))).toString(
                "base64",
            ),
        ).toBe(ink.slice(22));
        expect(
            (await readFile(join(dir, "submission-plain-ink.png"))).toString(
                "base64",
            ),
        ).toBe(ink.slice(22));
        expect(pending.plainImageSha256).toBe(pending.imageSha256);
        expect(pending.stage).toBe("pending");
        expect(pending.mode).toBe("calculatorCas");
        const completed = {
            ...pending,
            stage: "filled",
            gateway: {
                httpStatus: 200,
                response: { trace: { reading: "from the pen" } },
            },
            recognized: [{ id: "s1", value: "2/4" }],
            converted: [{ id: "s1", value: "\\frac{1}{2}" }],
            receipt: {
                filled: 1,
                readback: [{ id: "s1", value: "\\frac{1}{2}" }],
            },
        };
        await expect(
            archive.saveWebAnswer({ ...completed, imageSha256: "other" }),
        ).rejects.toThrow("不匹配");
        await expect(
            archive.saveWebAnswer({ ...completed, plainImageSha256: "other" }),
        ).rejects.toThrow("不匹配");
        await archive.saveWebAnswer(completed);
        expect(JSON.parse(await readFile(tracePath, "utf8"))).toEqual(
            completed,
        );
        await archive.saveWebAnswer({
            ...completed,
            stage: "fill-failed",
            error: "字段已变化",
        });
        expect(JSON.parse(await readFile(tracePath, "utf8")).error).toBe(
            "字段已变化",
        );
        await archive.saveWebAnswer({
            ...completed,
            siteId: "math-academy",
            context: { question: "synthetic question", fields: [] },
        });
        const privateTrace = JSON.parse(await readFile(tracePath, "utf8"));
        expect(privateTrace.stage).toBe("filled");
        expect(privateTrace.siteId).toBe("math-academy");
        for (const key of [
            "context",
            "gateway",
            "converted",
            "recognized",
            "receipt",
        ])
            expect(privateTrace[key]).toBeUndefined();
        expect((await readFile(record.path)).toString("base64")).toBe(
            input.png.slice(22),
        );
    });
    it("reports write failures without pretending to save, and permits retry", async () => {
        const { root, input } = await fixture();
        const blocked = join(root, "file");
        await writeFile(blocked, "occupied");
        let destination = blocked;
        const archive = new ArchiveStore(() => destination);
        await expect(archive.save(input)).rejects.toThrow();
        expect(archive.records.size).toBe(0);
        destination = root;
        expect((await archive.save(input)).id).toBe(input.id);
    });
    it("rejects invalid IDs, PNGs and mismatching dimensions", async () => {
        const { archive, input } = await fixture();
        expect(() => archive.save({ ...input, id: "../../escape" })).toThrow();
        expect(() =>
            archive.save({ ...input, png: "data:image/png;base64,eA==" }),
        ).toThrow();
        expect(() =>
            archive.save({ ...input, rect: { ...input.rect, width: 10 } }),
        ).toThrow();
    });
});

describe("formula task boundaries", () => {
    async function setup(provider: FormulaProvider | null) {
        const { archive, input } = await fixture();
        await archive.save(input);
        let contents = "";
        const writes: string[] = [];
        const clipboard: ClipboardPort = {
            readDigest: async () => clipboardDigest(contents),
            writeText: async (text) => {
                writes.push(text);
                contents = text;
            },
        };
        const delivery = new ResultClipboard(clipboard);
        const jobs = new FormulaJobs(
            archive,
            () => provider,
            delivery,
            () => {},
        );
        const create = (format: OutputFormat = "latex", studying = false) =>
            jobs.create(
                input.id,
                png(2, 2),
                {
                    x: 1,
                    y: 1,
                    width: 2,
                    height: 2,
                },
                format,
                undefined,
                studying,
            );
        return {
            jobs,
            create,
            writes,
            clipboard,
            delivery,
            readText: () => contents,
            changeClipboard: () => {
                contents = "another application";
            },
        };
    }
    it("recognizes while the archive is pending and writes only after it is saved", async () => {
        const recognize = vi.fn(async () => ({
            latex: "x^2+1",
            model: "fixture",
        }));
        const { jobs, create, writes, changeClipboard } = await setup({
            recognize,
        });
        const prepared = jobs.prepare(png(2, 2), "latex")!;
        await prepared.response;
        expect(jobs.jobs.size).toBe(0);
        expect(writes).toEqual([]);
        changeClipboard();
        const job = await create();
        await jobs.run(job.id, undefined, prepared);
        expect(recognize).toHaveBeenCalledTimes(1);
        expect(job.status).toBe("copied");
        expect(job.latex).toBe("x^2+1");
        expect(job.attempts?.[0].requestMs).toEqual(expect.any(Number));
        expect(writes).toEqual(["x^2+1"]);
    });

    it.each(["latex", "calculatorCas", "calculatorDecimal", "text"] as const)(
        "submission fallback uses exactly the ordinary %s recognition result without copying",
        async (format) => {
            vi.stubEnv(
                "ANNOTATION_CALCULATOR_ROOT",
                resolve("scripts/build-inputs/calculator"),
            );
            try {
                const formulas = ["159", "8", "151"];
                const recognize = vi.fn<FormulaProvider["recognize"]>(
                    async (_png, _signal, _format, _mode, multiple) => ({
                        latex: formulas.join(", "),
                        ...(multiple ? { formulas } : {}),
                        model: "fixture",
                    }),
                );
                const { jobs, create, writes } = await setup({ recognize });
                const job = await create(format, true);
                await jobs.run(job.id);
                const manual = await jobs.captureResult(job.id);
                const automatic = await jobs.readForFill(
                    png(2, 2),
                    format,
                    new AbortController().signal,
                    3,
                );
                expect(automatic).toEqual(manual);
                expect(writes).toEqual([job.latex]);
                expect(jobs.jobs.size).toBe(1);
                expect(recognize.mock.calls[0].slice(2)).toEqual(
                    recognize.mock.calls[1].slice(2),
                );
            } finally {
                vi.unstubAllEnvs();
            }
        },
    );
    it("can cancel a selection whose archive never completed", async () => {
        const recognize = vi.fn(async (_png, signal: AbortSignal) => {
            await new Promise<void>((resolve) =>
                signal.addEventListener("abort", () => resolve(), {
                    once: true,
                }),
            );
            signal.throwIfAborted();
            return { latex: "x", model: "fixture" };
        });
        const { jobs, writes } = await setup({ recognize });
        const prepared = jobs.prepare(png(2, 2), "latex")!;
        prepared.cancel();
        await expect(prepared.response).rejects.toMatchObject({
            name: "AbortError",
        });
        expect(jobs.jobs.size).toBe(0);
        expect(writes).toEqual([]);
    });
    it("leaves clipboard untouched with no provider", async () => {
        const { jobs, create, writes } = await setup(null);
        const job = await create();
        await jobs.run(job.id);
        expect(job.status).toBe("unconfigured");
        expect(writes).toEqual([]);
        expect(
            JSON.parse(
                await readFile(job.path.replace(".png", ".json"), "utf8"),
            ).status,
        ).toBe("unconfigured");
    });
    it("uses the captured study flag for preview, clipboard, retry and auto-detected math only", async () => {
        const raw = "$\\displaystyle \\dfrac{a}{2}$";
        const { jobs, create, writes } = await setup({
            recognize: async (_png, _signal, format) =>
                format === "auto"
                    ? { latex: raw, detectedType: "formula", model: "fixture" }
                    : format === "text"
                      ? { latex: "$5", model: "fixture" }
                      : {
                            latex: raw,
                            formulas: [raw, "$π$"],
                            model: "fixture",
                        },
        });
        const job = await create("markdown", true);
        await jobs.run(job.id);
        const value = "\\frac{a}{2}";
        expect(await jobs.captureResult(job.id)).toEqual({
            latex: `${value}, \\pi`,
            displayParts: [value, "\\pi"].map((text) => ({
                text,
                latex: text,
            })),
        });
        await jobs.copyCaptureResult(job.id);
        await jobs.run(job.id);
        await jobs.run((await create("auto", true)).id);
        await jobs.run((await create("text", true)).id);
        await jobs.run((await create("auto")).id);
        expect(writes).toEqual([
            ...Array(3).fill(`${value}, \\pi`),
            value,
            "$5",
            raw,
        ]);
    });
    it("copies a long group of independently valid Math Academy results without treating it as one formula", async () => {
        const first = `${"x+".repeat(2600)}1`;
        const second = `${"y+".repeat(2600)}2`;
        const { jobs, create, writes } = await setup({
            recognize: async () => ({
                latex: `${first}\n${second}`,
                formulas: [first, second],
                model: "fixture",
            }),
        });
        const job = await create("mathAcademy");
        await jobs.run(job.id);
        const group = `${first}, ${second}`;
        expect(group.length).toBeGreaterThan(10000);
        expect(job.status).toBe("copied");
        await jobs.copyCaptureResult(job.id);
        await jobs.copy(job.id, job.latex);
        expect(writes).toEqual([group, group, group]);
        expect(job.displayParts?.map(({ text }) => text)).toEqual([
            first,
            second,
        ]);
    });
    it("retains formula boundaries in clipboard actions and editing", async () => {
        const raw = ["$$\\dfrac{x,y}{2}$$", "\\ln|t-8|+K"];
        const { jobs, create, writes } = await setup({
            recognize: async () => ({
                latex: raw.join("\n"),
                formulas: raw,
                model: "fixture",
            }),
        });
        const job = await create("mathAcademy");
        await jobs.run(job.id);
        const parts = ["\\frac{x,y}{2}", "\\ln\\left|t-8\\right|+K"];
        expect(writes).toEqual([parts.join(", ")]);
        const original = job.displayParts;
        await jobs.copyCaptureResult(job.id, 0);
        await jobs.copyCaptureResult(job.id, 1);
        await jobs.copyCaptureResult(job.id, 0, "$$\\tfrac{2}{3}$$");
        expect(writes.slice(1)).toEqual([...parts, "\\frac{2}{3}"]);
        expect(job.displayParts).toBe(original);
        expect(job.latex).toBe(parts.join(", "));
        await expect(jobs.copyCaptureResult(job.id, 2)).rejects.toThrow();
        await expect(
            jobs.copyCaptureResult(job.id, 0, "\\unknown{x}"),
        ).rejects.toThrow();
        expect(writes).toHaveLength(4);
        await jobs.copy(job.id, ["$$\\tfrac{2}{3}$$", "\\left(4,5\\right)"]);
        const edited = ["\\frac{2}{3}", "\\left(4,5\\right)"];
        expect(job.displayParts?.map(({ text }) => text)).toEqual(edited);
        expect(job.recognizedLatex).toBe(raw.join("\n"));
        expect(
            captureResultAnswers(
                {
                    siteId: "math-academy",
                    partial: true,
                    context: {
                        question: "[[s1]] [[s2]]",
                        fields: [
                            { id: "s1", format: "latex", current: "" },
                            { id: "s2", format: "latex", current: "" },
                        ],
                    },
                },
                job,
            ),
        ).toEqual(
            edited.map((value, index) => ({ id: `s${index + 1}`, value })),
        );
        await jobs.copyCaptureResult(job.id);
        await jobs.copyCaptureResult(job.id, 1);
        expect(writes.slice(4)).toEqual([
            edited.join(", "),
            edited.join(", "),
            edited[1],
        ]);
        await expect(
            jobs.copy(job.id, ["x", "\\unknown{x}"]),
        ).rejects.toThrow();
        expect(job.displayParts?.map(({ text }) => text)).toEqual(edited);
        expect(writes).toHaveLength(7);
    });
    it("uses the same independent clipboard parts for decimal calculator and CAS results", async () => {
        vi.stubEnv(
            "ANNOTATION_CALCULATOR_ROOT",
            resolve("scripts/build-inputs/calculator"),
        );
        try {
            const formulas = ["1/8", "sqrt(3)*x"];
            const { jobs, create, writes } = await setup({
                recognize: async () => ({
                    latex: formulas.join("\n"),
                    formulas,
                    model: "fixture",
                }),
            });
            const decimal = await create("calculatorDecimal", true);
            await jobs.run(decimal.id);
            expect(decimal.status).toBe("copied");
            expect(decimal.displayParts?.[0]).toEqual({
                text: "0.125",
                latex: undefined,
            });
            const expected = decimal.displayParts!.map((part) => part.text);
            expect(expected).toHaveLength(2);
            await jobs.copyCaptureResult(decimal.id, 0);
            await jobs.copyCaptureResult(decimal.id, 1);
            await jobs.copy(decimal.id, decimal.latex);
            expect(writes).toEqual([
                expected.join(", "),
                ...expected,
                expected.join(", "),
            ]);
            const cas = await create("calculatorCas");
            await jobs.run(cas.id);
            await jobs.copy(cas.id, ["$$\\dfrac{1}{8}$$", "\\sqrt{3}x"]);
            expect(cas.displayParts?.map((part) => part.text)).toEqual([
                "\\frac{1}{8}",
                "\\sqrt{3}x",
            ]);
            await jobs.copyCaptureResult(cas.id, 0);
            expect(writes.at(-1)).toBe("\\frac{1}{8}");
        } finally {
            vi.unstubAllEnvs();
        }
    });
    it.each(["calculatorDecimal", "calculatorCas"] as const)(
        "keeps natural logarithms and absolute values in %s study copies",
        async (format) => {
            vi.stubEnv(
                "ANNOTATION_CALCULATOR_ROOT",
                resolve("scripts/build-inputs/calculator"),
            );
            try {
                const expression = "ln(abs(t-8))-ln(abs(t+7))+K";
                const { jobs, create, writes } = await setup({
                    recognize: async () => ({
                        latex: expression,
                        formulas: [expression],
                        model: "fixture",
                    }),
                });
                const job = await create(format, true);
                await jobs.run(job.id);
                expect(job.status).toBe("copied");
                expect(job.displayParts).toHaveLength(1);
                expect(job.latex.match(/\\ln\\left\(\\left\|/g)).toHaveLength(
                    2,
                );
                expect(job.latex).toContain("K");
                expect(job.latex).not.toMatch(/log|,/);
                await jobs.copyCaptureResult(job.id);
                await jobs.copy(job.id, job.latex);
                expect(writes).toEqual(Array(3).fill(job.latex));
                expect(job.recognizedLatex).toBe(expression);
            } finally {
                vi.unstubAllEnvs();
            }
        },
    );
    it("rounds each usable decimal result when the selection mixes several formulas", async () => {
        vi.stubEnv(
            "ANNOTATION_CALCULATOR_ROOT",
            resolve("scripts/build-inputs/calculator"),
        );
        try {
            const formulas = [
                "37\\%",
                "\\int_0^1 t\\,dt",
                "\\sin 37^\\circ",
                "1/0",
            ];
            const { jobs, create, writes } = await setup({
                recognize: async () => ({
                    latex: formulas.join("\n"),
                    formulas,
                    sourceFormulas: formulas,
                    calculatorSupported: false,
                    calculatorParts: [
                        "(37/100)",
                        null,
                        "sin((37*π/180))",
                        "1/0",
                    ],
                    model: "fixture",
                }),
            });
            const job = await create("calculatorDecimal", true);
            await jobs.run(job.id);
            expect(job.status).toBe("review");
            expect(job.displayParts?.map(({ text }) => text)).toEqual([
                "0.37",
                formulas[1],
                "0.602",
                "1/0",
            ]);
            expect(job.message).toContain("第 2、4 条");
            expect(writes).toEqual([]);
        } finally {
            vi.unstubAllEnvs();
        }
    });
    it("keeps readable uncertain recognition available for manual copy", async () => {
        const warning = "Check the fraction strokes.";
        const { jobs, create, writes } = await setup({
            recognize: async () => ({
                latex: "1+2",
                formulas: ["1+2"],
                sourceFormulas: ["1+2"],
                recognitionWarning: warning,
                model: "fixture",
            }),
        });
        const job = await create("latex", true);
        await jobs.run(job.id);
        expect(job.status).toBe("review");
        expect(job.recognitionWarning).toBe(warning);
        expect(job.outputIssue).toBeUndefined();
        expect(job.latex).toBe("1+2");
        expect(writes).toEqual([]);
        await jobs.copyCaptureResult(job.id);
        expect(writes).toEqual(["1+2"]);
    });
    it("adapts Math Academy locally and preserves the gateway transcription", async () => {
        const raw = "\\displaystyle \\dfrac{X+x}{2}";
        const recognize = vi.fn<FormulaProvider["recognize"]>(async () => ({
            latex: raw,
            model: "test",
        }));
        const { jobs, create, writes } = await setup({ recognize });
        const job = await create("mathAcademy");
        await jobs.run(job.id);
        expect(recognize.mock.calls[0][2]).toBe("latex");
        expect(job.recognizedLatex).toBe(raw);
        expect(job.outputFormat).toBe("mathAcademy");
        expect(writes).toEqual(["\\frac{X+x}{2}"]);
        await jobs.copy(job.id, "$$\\tfrac{a}{b}$$");
        expect(writes[1]).toBe("\\frac{a}{b}");
        expect(job.recognizedLatex).toBe(raw);
        await jobs.run(job.id);
        expect(recognize.mock.calls[1][2]).toBe("latex");
        expect(job.outputFormat).toBe("mathAcademy");
    });
    it("retains unsupported Math Academy output without writing the clipboard", async () => {
        const raw = "\\begin{aligned}x&=1\\\\y&=2\\end{aligned}";
        const { jobs, create, writes } = await setup({
            recognize: async () => ({ latex: raw, model: "test" }),
        });
        const job = await create("mathAcademy");
        await jobs.run(job.id);
        expect(job.status).toBe("review");
        expect(job.latex).toBe(raw);
        expect(job.outputIssue).toContain("Math Academy");
        expect(writes).toEqual([]);
        await expect(jobs.copy(job.id, raw)).rejects.toThrow("Math Academy");
        await expect(jobs.copyCaptureResult(job.id)).rejects.toThrow(
            "Math Academy",
        );
        expect(writes).toEqual([]);
        expect(
            JSON.parse(
                await readFile(job.path.replace(".png", ".json"), "utf8"),
            ).recognizedLatex,
        ).toBe(raw);
        await jobs.copy(job.id, "x=1");
        expect(job.outputIssue).toBeUndefined();
        expect(writes).toEqual(["x=1"]);
    });
    it("copies a successful result once despite repeated triggers", async () => {
        const provider = {
            recognize: vi.fn(async () => ({ latex: "x^2+1=0", model: "test" })),
        };
        const { jobs, create, writes } = await setup(provider);
        const job = await create();
        await Promise.all([jobs.run(job.id), jobs.run(job.id)]);
        expect(provider.recognize).toHaveBeenCalledTimes(1);
        expect(writes).toEqual(["x^2+1=0"]);
        expect(job.status).toBe("copied");
    });
    it("uses a fresh substitution scope for each recognized expression", async () => {
        vi.stubEnv(
            "ANNOTATION_CALCULATOR_ROOT",
            resolve("scripts/build-inputs/calculator"),
        );
        try {
            const formulas = ["a+1;a=2", "a+1;a=7"];
            const recognize = vi.fn<FormulaProvider["recognize"]>(async () => ({
                latex: formulas.join("\n"),
                formulas,
                model: "fixture",
            }));
            const { jobs, create, writes } = await setup({ recognize });
            const job = await create("calculatorCas");
            await jobs.run(job.id);
            expect(recognize.mock.calls[0]?.slice(2)).toEqual([
                "calculator",
                undefined,
                true,
            ]);
            expect(job.recognizedLatex).toBe(formulas.join("\n"));
            expect(job.status).toBe("copied");
            expect(job.latex).toBe("3, 8");
            expect(writes).toEqual(["3, 8"]);
        } finally {
            vi.unstubAllEnvs();
        }
    });
    it.each(["calculatorCas", "calculatorDecimal"] as const)(
        "simplifies trig products before Math Academy display and copy in %s",
        async (format) => {
            vi.stubEnv(
                "ANNOTATION_CALCULATOR_ROOT",
                resolve("scripts/build-inputs/calculator"),
            );
            try {
                const formula = "4*t^(2)*(-((1)/(4))*cos(3*t))";
                const { jobs, create, writes } = await setup({
                    recognize: async () => ({
                        latex: formula,
                        formulas: [formula],
                        sourceFormulas: ["4t^2(-\\frac{1}{4}\\cos 3t)"],
                        model: "fixture",
                    }),
                });
                const job = await create(format, true);
                await jobs.run(job.id);
                const expected = "-t^{2} \\cdot \\cos\\left(3 \\cdot t\\right)";
                expect(job.status).toBe("copied");
                expect(job.displayParts).toEqual([
                    { text: expected, latex: expected },
                ]);
                expect(writes).toEqual([expected]);
            } finally {
                vi.unstubAllEnvs();
            }
        },
    );
    it("copies CAS fractions as Math Academy LaTeX and keeps the plain calculator notation", async () => {
        vi.stubEnv(
            "ANNOTATION_CALCULATOR_ROOT",
            resolve("scripts/build-inputs/calculator"),
        );
        try {
            const { jobs, create, writes } = await setup({
                recognize: async () => ({ latex: "3/8", model: "fixture" }),
            });
            const cas = await create("calculatorCas");
            await jobs.run(cas.id);
            const plain = await create("calculator");
            await jobs.run(plain.id);
            expect(cas.status).toBe("copied");
            expect(cas.latex).toBe("\\frac{3}{8}");
            expect(cas.recognizedLatex).toBe("3/8");
            expect(plain.displayParts).toEqual([
                { text: "3/8", latex: "\\frac{3}{8}" },
            ]);
            expect(writes).toEqual(["\\frac{3}{8}", "3/8"]);
            const study = await create("calculator", true);
            await jobs.run(study.id);
            expect(study.latex).toBe(cas.latex);
        } finally {
            vi.unstubAllEnvs();
        }
    });
    it.each([
        [
            "latex",
            ["\\frac{x,y}{z}", "\\begin{matrix}a&b\\\\\nc&d\\end{matrix}"],
            ", ",
        ],
        ["inlineMath", ["$x$", "$y$"], ", "],
        ["markdown", ["$$\nx\n$$", "$$\ny\n$$"], "\n\n,\n\n"],
    ] as const)(
        "separates independent %s results without splitting a formula",
        async (format, parts, separator) => {
            const formulas = [...parts];
            const raw = formulas.join("\n");
            const { jobs, create, writes } = await setup({
                recognize: async () => ({
                    latex: raw,
                    formulas,
                    model: "fixture",
                }),
            });
            const job = await create(format);
            await jobs.run(job.id);
            expect(job.recognizedLatex).toBe(raw);
            expect(job.latex).toBe(formulas.join(separator));
            expect(writes).toEqual([job.latex]);
        },
    );
    it("writes over clipboard content copied while recognition is running", async () => {
        let resolve!: (value: { latex: string; model: string }) => void;
        const task = new Promise<{ latex: string; model: string }>((r) => {
            resolve = r;
        });
        const { jobs, create, writes, changeClipboard, readText } = await setup(
            {
                recognize: () => task,
            },
        );
        const job = await create();
        const running = jobs.run(job.id);
        await vi.waitFor(() => expect(job.status).toBe("recognizing"));
        changeClipboard();
        resolve({ latex: "x", model: "test" });
        await expect(jobs.captureResult(job.id)).resolves.toEqual({
            latex: "x",
            displayParts: [{ text: "x", latex: "x" }],
        });
        await running;
        expect(job.status).toBe("copied");
        expect(writes).toEqual(["x"]);
        expect(readText()).toBe("x");
    });
    it("retries a silent clipboard write failure and confirms the text", async () => {
        const { jobs, create, writes, clipboard, readText } = await setup({
            recognize: async () => ({ latex: "x", model: "fixture" }),
        });
        const write = vi
            .spyOn(clipboard, "writeText")
            .mockResolvedValueOnce(undefined);
        const job = await create();
        await jobs.run(job.id);
        expect(write).toHaveBeenCalledTimes(2);
        expect(writes).toEqual(["x"]);
        expect(readText()).toBe("x");
        expect(job.status).toBe("copied");
    });

    it("writes a recognition result even after a manual copy", async () => {
        const { jobs, delivery, create, readText } = await setup({
            recognize: async () => ({ latex: "recognized", model: "fixture" }),
        });
        const earlier = jobs.prepare(png(2, 2), "latex");
        await expect(delivery.copy("manually chosen")).resolves.toBe("copied");
        const pending = await create();
        await jobs.run(pending.id, undefined, earlier);
        expect(pending.status).toBe("copied");
        expect(readText()).toBe("recognized");
    });

    it("reports clipboard replacement even after confirming the original write", async () => {
        const { jobs, create, changeClipboard } = await setup({
            recognize: async () => ({ latex: "confirmed", model: "fixture" }),
        });
        const job = await create();
        await jobs.run(job.id);
        await expect(jobs.clipboardStatus()).resolves.toEqual({
            available: true,
            confirmedIds: [job.id],
        });
        changeClipboard();
        await expect(jobs.clipboardStatus()).resolves.toEqual({
            available: true,
            confirmedIds: [],
        });
        expect(job.latex).toBe("confirmed");
    });

    it("confirms each queued write before the next write starts", async () => {
        const { delivery, clipboard, readText, writes } = await setup(null);
        const write = clipboard.writeText;
        let entered!: () => void;
        let release!: () => void;
        const enteredWrite = new Promise<void>((resolve) => {
            entered = resolve;
        });
        const holdWrite = new Promise<void>((resolve) => {
            release = resolve;
        });
        vi.spyOn(clipboard, "writeText").mockImplementationOnce(
            async (text) => {
                entered();
                await holdWrite;
                await write(text);
            },
        );
        const earlier = delivery.copy("earlier output");
        await enteredWrite;
        const latest = delivery.copy("latest output");
        release();
        await expect(earlier).resolves.toBe("copied");
        await expect(latest).resolves.toBe("copied");
        expect(writes).toEqual(["earlier output", "latest output"]);
        expect(readText()).toBe("latest output");
    });

    it("rewrites the result if another program replaces it before verification", async () => {
        const { create, jobs, clipboard, changeClipboard, writes } =
            await setup({
                recognize: async () => ({ latex: "x", model: "fixture" }),
            });
        const readDigest = clipboard.readDigest;
        vi.spyOn(clipboard, "readDigest").mockImplementationOnce(() => {
            changeClipboard();
            return readDigest();
        });
        const job = await create();
        await jobs.run(job.id);
        expect(job.status).toBe("copied");
        expect(writes).toEqual(["x", "x"]);
        await expect(jobs.clipboardStatus()).resolves.toEqual({
            available: true,
            confirmedIds: [job.id],
        });
    });

    it("reports failure if neither automatic nor manual writes can be verified", async () => {
        const { jobs, create, clipboard, changeClipboard, readText } =
            await setup({
                recognize: async () => ({ latex: "x", model: "fixture" }),
            });
        const write = vi
            .spyOn(clipboard, "writeText")
            .mockImplementation(async () => {
                changeClipboard();
            });
        const job = await create();
        await jobs.run(job.id);
        expect(write.mock.calls.length).toBeGreaterThan(1);
        expect(readText()).toBe("another application");
        expect(job.status).toBe("review");
        write.mockResolvedValue(undefined);
        await expect(jobs.copy(job.id, "x")).rejects.toThrow(
            "剪贴板写入未确认",
        );
        expect(job.status).toBe("review");
    });

    it("writes both selections even while the second archive is still pending", async () => {
        let finishEarlier!: (value: { latex: string; model: string }) => void;
        const earlier = new Promise<{ latex: string; model: string }>(
            (resolve) => {
                finishEarlier = resolve;
            },
        );
        const recognize = vi
            .fn<FormulaProvider["recognize"]>(async () => ({
                latex: "y",
                model: "fixture",
            }))
            .mockReturnValueOnce(earlier);
        const { jobs, create, writes } = await setup({ recognize });
        const firstJob = await create();
        const first = jobs.run(firstJob.id);
        await vi.waitFor(() => expect(recognize).toHaveBeenCalledTimes(1));
        const next = jobs.prepare(png(2, 2), "latex");
        finishEarlier({ latex: "x", model: "fixture" });
        await first;
        expect(firstJob.status).toBe("copied");
        expect(writes).toEqual(["x"]);
        const lastJob = await create();
        await jobs.run(lastJob.id, undefined, next);
        expect(lastJob.status).toBe("copied");
        expect(writes).toEqual(["x", "y"]);
    });
    it("attempts writes before reading and retries a temporarily unavailable system read", async () => {
        const recognize = vi.fn(async () => ({ latex: "x", model: "test" }));
        const { jobs, create, writes, clipboard } = await setup({ recognize });
        let writesAtFirstRead: string[] | undefined;
        vi.spyOn(clipboard, "readDigest").mockImplementationOnce(async () => {
            writesAtFirstRead = [...writes];
            throw new Error("Clipboard temporarily unavailable");
        });
        const job = await create();
        await jobs.run(job.id);
        expect(recognize).toHaveBeenCalledOnce();
        expect(writesAtFirstRead).toEqual(["x"]);
        expect(job.status).toBe("copied");
        expect(writes).toEqual(["x", "x"]);
    });
    it("retains archive and clipboard on provider failure", async () => {
        const { jobs, create, writes } = await setup({
            recognize: async () => {
                throw new Error("HTTP 503");
            },
        });
        const job = await create();
        await jobs.run(job.id);
        expect(job.status).toBe("error");
        expect(await readFile(job.path)).toBeTruthy();
        expect(writes).toEqual([]);
    });
    it("rejects formula rectangles outside the archived capture", async () => {
        const { jobs } = await setup(null);
        await expect(
            jobs.create("absent", png(), { x: -1, y: 0, width: 4, height: 4 }),
        ).rejects.toThrow();
    });
});

describe("provider and pixel mapping", () => {
    it("normalizes presentation wrappers without simplifying mathematics", () => {
        expect(normalizeLatex("```latex\n\\frac{a+b}{c}\n```")).toBe(
            "\\frac{a+b}{c}",
        );
        expect(normalizeLatex("$$x^{2}+1=0$$")).toBe("x^{2}+1=0");
        expect(() => normalizeLatex("UNREADABLE")).toThrow();
    });
    it("sends only the formula image to the vision model", async () => {
        const request = vi.fn(
            async () =>
                new Response(
                    JSON.stringify({
                        model: "deepseek-flash",
                        choices: [
                            {
                                finish_reason: "stop",
                                message: {
                                    content: "X^{2}+x=0",
                                    reasoning_content:
                                        "This must not enter the clipboard.",
                                },
                            },
                        ],
                    }),
                ),
        ) as unknown as typeof fetch;
        const provider = deepSeekProvider(
            "test-key",
            "deepseek-flash",
            request,
        );
        expect(
            (await provider.recognize(png(), new AbortController().signal))
                .latex,
        ).toBe("X^{2}+x=0");
        const body = JSON.parse(
            vi.mocked(request).mock.calls[0][1]?.body as string,
        );
        expect(body.messages[1].content[1].image_url.url).toBe(png());
        expect(body.model).toBe("deepseek-flash");
    });
    it("does not return partial or error responses as successful OCR", async () => {
        const request = vi.fn(
            async () =>
                new Response(
                    JSON.stringify({
                        choices: [
                            {
                                finish_reason: "length",
                                message: { content: "x+" },
                            },
                        ],
                    }),
                ),
        ) as unknown as typeof fetch;
        await expect(
            deepSeekProvider("key", "model", request).recognize(
                png(),
                new AbortController().signal,
            ),
        ).rejects.toThrow("完整");
    });
    it("maps reversed, fractional and clipped coordinates to pixel bounds", () => {
        expect(
            selectedRect({ x: 30.4, y: 24.2 }, { x: 5.5, y: 2.2 }, 100, 100),
        ).toEqual({ x: 5, y: 2, width: 26, height: 23 });
        expect(
            selectedRect({ x: -2, y: -10 }, { x: 150, y: 50 }, 100, 60),
        ).toEqual({ x: 0, y: 0, width: 100, height: 50 });
    });
    it("keeps isolated marks and interior spacing when trimming handwriting", () => {
        const width = 17;
        const height = 9;
        const pixels = new Uint8ClampedArray(width * height * 4);
        pixels[3] = 8;
        expect(inkBounds(pixels, width, height)).toBeNull();
        pixels[(width * 2 + 13) * 4 + 3] = 9;
        expect(inkBounds(pixels, width, height)).toEqual({
            x: 13,
            y: 2,
            width: 1,
            height: 1,
        });
        pixels[(width * 8 + 4) * 4 + 3] = 255;
        pixels[(width * 8 + 16) * 4 + 3] = 13;
        expect(inkBounds(pixels, width, height)).toEqual({
            x: 4,
            y: 2,
            width: 13,
            height: 7,
        });
    });
});
