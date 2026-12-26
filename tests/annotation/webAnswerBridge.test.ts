import { EventEmitter } from "node:events";
import type { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import {
    guideCoversEntry,
    type WebAnswerImageBox,
    type WebAnswerLog,
    type WebQuestionContext,
    webAnswerFieldTargets,
    webAnswerImageBoxes,
} from "../../lib/annotation";
import { WebAnswerBridge } from "../../src/main/webAnswerBridge";
import {
    captureResultAnswers,
    formatWebAnswers,
    positionedWebAnswerField,
    recognizeWebAnswers,
    resolveCaptureResultAnswers,
    selectWebAnswerFields,
} from "../../src/main/webAnswerFormats";

it("waits for the browser to reconnect without changing the capture timestamp", async () => {
    const bridge = new WebAnswerBridge();
    const transport = bridge as unknown as {
        attach(peer: Socket): void;
        send: (peer: Socket, message: object) => Promise<unknown>;
    };
    const peer = new EventEmitter() as Socket;
    const context = { question: "Fill [[s1]]", fields: [] };
    const send = vi.spyOn(transport, "send").mockResolvedValue({
        token: "test-binding",
        context,
    });
    const now = vi.spyOn(Date, "now").mockReturnValue(100);
    try {
        const pending = bridge.bind({ x: 200, y: 300 });
        expect(send).not.toHaveBeenCalled();
        now.mockReturnValue(400);
        transport.attach(peer);
        await expect(pending).resolves.toMatchObject({ peer, context });
        expect(send).toHaveBeenCalledWith(
            peer,
            expect.objectContaining({ capturedAt: 100, action: "bind" }),
            expect.any(Number),
        );
    } finally {
        peer.emit("close");
        bridge.close();
        now.mockRestore();
    }
});

it("recovers delayed snapshots and lost receipts without retargeting or repeating a write", async () => {
    vi.useFakeTimers();
    const bridge = new WebAnswerBridge();
    const peer = new EventEmitter() as Socket;
    const sent: { action: string; token?: string; operation?: string }[] = [];
    const context = {
        question: "[[s1]]",
        fields: [{ id: "s1", format: "text", current: "" }],
    };
    peer.write = ((frame: Buffer) => {
        const message = JSON.parse(frame.subarray(4).toString());
        sent.push(message);
        if (sent.length === 2 || message.action === "fill") return true;
        const result =
            message.action === "receipt"
                ? { filled: 1 }
                : {
                      token: "original",
                      siteId: "math-academy",
                      studying: true,
                      ...(message.action === "bind"
                          ? { deferred: true }
                          : { context }),
                  };
        const body = Buffer.from(JSON.stringify({ id: message.id, result }));
        const header = Buffer.alloc(4);
        header.writeUInt32LE(body.length);
        peer.emit("data", header);
        peer.emit("data", body);
        return true;
    }) as Socket["write"];
    try {
        (bridge as unknown as { attach(socket: Socket): void }).attach(peer);
        const source = await bridge.capture({ x: 40, y: 40 });
        expect(source.studying).toBe(true);
        const slow = expect(source.read()).rejects.toThrow("题面读取");
        await vi.advanceTimersByTimeAsync(4300);
        await slow;
        const target = await source.read();
        const filling = bridge.fill(target, [{ id: "s1", value: "7" }]);
        await vi.advanceTimersByTimeAsync(6600);
        await expect(filling).resolves.toEqual({ filled: 1 });
        expect(sent.map((item) => item.action)).toEqual([
            "bind",
            "question",
            "question",
            "fill",
            "receipt",
        ]);
        expect(sent.slice(1).every((item) => item.token === "original")).toBe(
            true,
        );
        expect(sent[4].operation).toBe(sent[3].operation);
    } finally {
        peer.emit("close");
        bridge.close();
        vi.useRealTimers();
    }
});

it("selects guided entries among existing answers and otherwise uses the remaining blanks", () => {
    const context: WebQuestionContext = {
        question: "Values: [[s1]], [[s2]], [[s3]]",
        fields: [
            { id: "s1", format: "text", current: "" },
            { id: "s2", format: "text", current: "0" },
            { id: "s3", format: "text", current: "" },
        ],
    };
    const target = { context, partial: true };
    const guide = (id: string): WebAnswerImageBox => [id, 10, 10, 30, 30];
    const ids = (value: WebQuestionContext) =>
        webAnswerFieldTargets(value).map((field) => field.id);
    const blanks = selectWebAnswerFields(target, []);
    expect(ids(blanks.context)).toEqual(["s1", "s3"]);
    expect(blanks.context.targetIds).toBeUndefined();
    const mixed = selectWebAnswerFields(target, [guide("s2"), guide("s3")]);
    expect(ids(mixed.context)).toEqual(["s2", "s3"]);
    expect(mixed.context.fields).toEqual(context.fields);
    expect(ids(selectWebAnswerFields(target, [guide("s1")]).context)).toEqual([
        "s1",
    ]);
    const filled = {
        ...context,
        fields: context.fields.map((field) => ({
            ...field,
            current: field.current || "2",
        })),
    };
    expect(
        ids(selectWebAnswerFields({ ...target, context: filled }, []).context),
    ).toEqual(["s1", "s2", "s3"]);
    expect(
        ids(selectWebAnswerFields({ context }, [guide("s2")]).context),
    ).toEqual(["s1", "s3"]);
});

it("only paints guides with local ink and leaves a crossing expression intact", () => {
    const width = 160;
    const height = 100;
    const data = new Uint8ClampedArray(width * height * 4);
    const ink = { width, height, data };
    const write = (left: number, right: number, row: number) => {
        for (let x = left; x < right; x++)
            data[(row * width + x) * 4 + 3] = 255;
    };
    const guide = { x: 55, y: 24, width: 20, height: 20 };
    write(54, 77, 34);
    write(20, 32, 34);
    write(103, 125, 34);
    expect(guideCoversEntry(ink, guide)).toBe(true);
    expect(guideCoversEntry(ink, { ...guide, y: 62 })).toBe(false);

    write(42, 53, 28);
    write(81, 93, 34);
    expect(guideCoversEntry(ink, guide)).toBe(false);
});

it("keeps formula conversion specific to Math Academy, including old extensions", async () => {
    const bridge = new WebAnswerBridge();
    const peer = {} as Socket;
    const transport = bridge as unknown as {
        peers: Set<Socket>;
        send: (peer: Socket, message: object) => Promise<unknown>;
    };
    transport.peers.add(peer);
    const context = {
        question: "Fill [[s1]]",
        fields: [{ id: "s1", format: "latex", current: "" }],
    };
    const original = "\\displaystyle \\dfrac{1}{2}";
    const send = vi.spyOn(transport, "send");
    for (const [siteId, expected] of [
        [undefined, "\\frac{1}{2}"],
        ["math-academy", "\\frac{1}{2}"],
        ["fixture-site", original],
    ]) {
        send.mockResolvedValueOnce({ token: "fixture", siteId, context });
        const target = await bridge.bind({ x: 40, y: 40 });
        expect(target.siteId).toBe(siteId ?? "math-academy");
        send.mockResolvedValueOnce({ filled: 1 });
        await bridge.fill(
            target,
            formatWebAnswers(target, [{ id: "s1", value: original }]),
        );
        expect(send).toHaveBeenLastCalledWith(
            peer,
            expect.objectContaining({
                answers: [{ id: "s1", value: expected }],
            }),
            6500,
        );
    }
});

it("projects actual browser blanks into the submitted ink crop across a scaled screen origin", () => {
    const display = {
        bounds: { x: -800, y: 100, width: 800, height: 600 },
        scaleFactor: 1.5,
    };
    const rect = { x: 75, y: 30, width: 300, height: 150 };
    expect(
        webAnswerImageBoxes(
            [
                { id: "s1", x: -700, y: 150, width: 40, height: 25 },
                { id: "s2", x: -760, y: 110, width: 30, height: 20 },
                { id: "s3", x: -300, y: 150, width: 30, height: 25 },
            ],
            display,
            rect,
        ),
    ).toEqual([
        ["s1", 250, 300, 450, 550],
        ["s2", 0, 0, 100, 100],
    ]);
});

it("falls back unless a connected browser explicitly accepts the annotation", async () => {
    const bridge = new WebAnswerBridge();
    const transport = bridge as unknown as {
        peers: Set<Socket>;
        send: (peer: Socket, message: object) => Promise<unknown>;
    };
    await expect(bridge.annotatePage()).resolves.toBe(false);
    transport.peers.add({} as Socket);
    transport.peers.add({} as Socket);
    const send = vi
        .spyOn(transport, "send")
        .mockRejectedValue(Error("offline"));
    send.mockResolvedValueOnce({ filled: 1 });
    await expect(bridge.annotatePage()).resolves.toBe(false);
    send.mockResolvedValueOnce(true);
    await expect(bridge.annotatePage()).resolves.toBe(true);
    expect(send).toHaveBeenCalledWith(
        expect.anything(),
        { action: "annotatePage", until: expect.any(Number) },
        1250,
    );
});

const resultTarget = {
    siteId: "math-academy",
    partial: true,
    context: {
        question: "[[s1]] [[s2]] [[s3]]",
        fields: [
            { id: "s1", format: "latex", current: "" },
            { id: "s2", format: "text", current: "0" },
            { id: "s3", format: "text", current: "" },
        ],
    } satisfies WebQuestionContext,
};

it("maps the displayed parts in field order, skipping filled controls and preserving internal commas", () => {
    const parts = ["\\dfrac{1}{2}", "a,b"];
    expect(
        captureResultAnswers(resultTarget, {
            latex: parts.join(", "),
            displayParts: parts.map((text) => ({ text })),
        }),
    ).toEqual([
        { id: "s1", value: "\\frac{1}{2}" },
        { id: "s3", value: "a,b" },
    ]);
});

it("splits only outer separators and leaves single-field answers intact", () => {
    expect(
        captureResultAnswers(resultTarget, { latex: "(2,3)， x\\,y" }),
    ).toEqual([
        { id: "s1", value: "(2,3)" },
        { id: "s3", value: "x\\,y" },
    ]);
    expect(
        captureResultAnswers(
            {
                ...resultTarget,
                context: {
                    question: "[[s1]]",
                    fields: resultTarget.context.fields.slice(0, 1),
                },
            },
            { latex: "a,b" },
        ),
    ).toEqual([{ id: "s1", value: "a,b" }]);
});

it("offers full batches to the existing conflict check and rejects incompatible batches before writing", () => {
    expect(
        captureResultAnswers(resultTarget, { latex: "1, 2, 3" }).map(
            (a) => a.id,
        ),
    ).toEqual(["s1", "s2", "s3"]);
    for (const latex of ["1", "1,,3", "1,2,3,4"]) {
        expect(() => captureResultAnswers(resultTarget, { latex })).toThrow(
            /数量/,
        );
    }
    expect(() =>
        captureResultAnswers(
            { ...resultTarget, partial: false },
            { latex: "1,2,3" },
        ),
    ).toThrow(/数量/);
    expect(() =>
        captureResultAnswers(
            { ...resultTarget, siteId: "other" },
            { latex: "1,2" },
        ),
    ).toThrow(/Math Academy/);
    expect(() =>
        captureResultAnswers(
            {
                ...resultTarget,
                context: {
                    question: "",
                    fields: [{ id: "s1", format: "choice", current: "" }],
                },
            },
            { latex: "1" },
        ),
    ).toThrow(/文本框/);
});

function submissionLog(mode: WebAnswerLog["mode"] = "latex"): WebAnswerLog {
    return {
        archiveId: "fixture",
        rect: { x: 0, y: 0, width: 80, height: 80 },
        screenId: 1,
        mode,
        stage: "pending",
        imageSha256: "fixture",
        startedAt: "",
        updatedAt: "",
    };
}

it.each([
    {
        name: "three independent integers",
        values: ["159", "8", "151"],
        current: ["", "", ""],
        guides: [],
    },
    {
        name: "three integers with selected guides",
        values: ["159", "8", "151"],
        current: ["", "", ""],
        guides: ["s1", "s3"],
    },
    {
        name: "separate horizontal or vertical fractions",
        values: ["-\\dfrac{3}{5}", "\\frac{7}{2}", "-1"],
        current: ["", "", ""],
        guides: ["s3"],
    },
    {
        name: "two answers after failed contextual mapping",
        values: ["-3e^{-3t}", "4"],
        current: ["", ""],
        guides: ["s1"],
    },
    {
        name: "two remaining answers on a partially filled page",
        values: ["159", "151"],
        current: ["", "8", ""],
        guides: [],
    },
    {
        name: "overwrite a guided filled answer",
        values: ["8"],
        current: ["159", "0", "151"],
        guides: ["s2"],
    },
])(
    "direct submission recovers $name using shared recognition and fill mapping",
    async ({ values, current, guides }) => {
        const target = {
            siteId: "math-academy",
            partial: true,
            context: {
                question: current.map((_, i) => `[[s${i + 1}]]`).join(" "),
                fields: current.map((value, i) => ({
                    id: `s${i + 1}`,
                    format: "latex" as const,
                    current: value,
                })),
            },
        };
        const selection = selectWebAnswerFields(
            target,
            guides.map((id) => [id, 0, 0, 100, 100]),
        );
        const selected = { ...target, context: selection.context };
        const displayParts = values.map((text) => ({ text }));
        const ordinary = { latex: values.join(", "), displayParts };
        const readFields = vi.fn().mockRejectedValue(Error("逐框识别未确认"));
        const readPlain = vi.fn().mockResolvedValue(ordinary);
        const log = submissionLog();
        expect(
            await recognizeWebAnswers(
                selected,
                log,
                new AbortController().signal,
                readFields,
                readPlain,
            ),
        ).toEqual(captureResultAnswers(selected, ordinary));
        expect(readFields).toHaveBeenCalledTimes(1);
        expect(readPlain).toHaveBeenCalledTimes(1);
        expect(log.plainRecognition).toEqual(ordinary);
        expect(log.fieldRecognitionError).toBe("逐框识别未确认");
    },
);

it("retains a contextual mapping when available, and preserves incomplete, aborted and option-field safeguards", async () => {
    const recognized = [
        { id: "s1", value: "7" },
        { id: "s3", value: "9" },
    ];
    const readFields = vi.fn().mockResolvedValue(recognized);
    const readPlain = vi.fn().mockResolvedValue({ latex: "7" });
    const controller = new AbortController();
    expect(
        await recognizeWebAnswers(
            resultTarget,
            submissionLog(),
            controller.signal,
            readFields,
            readPlain,
        ),
    ).toEqual(recognized);
    expect(readPlain).not.toHaveBeenCalled();
    readFields.mockRejectedValue(Error("逐框失败"));
    await expect(
        recognizeWebAnswers(
            resultTarget,
            submissionLog(),
            controller.signal,
            readFields,
            readPlain,
        ),
    ).rejects.toThrow(/对应的空位/);
    readPlain.mockClear();
    const choice = {
        ...resultTarget,
        context: {
            question: "[[s1]]",
            fields: [{ id: "s1", current: "", format: "choice" as const }],
        },
    };
    await expect(
        recognizeWebAnswers(
            choice,
            submissionLog(),
            controller.signal,
            readFields,
            readPlain,
        ),
    ).rejects.toThrow("逐框失败");
    controller.abort();
    await expect(
        recognizeWebAnswers(
            resultTarget,
            submissionLog(),
            controller.signal,
            readFields,
            readPlain,
        ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(readPlain).not.toHaveBeenCalled();
});

const twoBlankTarget = {
    siteId: "math-academy",
    partial: true,
    context: {
        question: "x=[[s1]], y=[[s2]]",
        fields: [
            { id: "s1", format: "latex", current: "" },
            { id: "s2", format: "latex", current: "" },
        ],
    } satisfies WebQuestionContext,
};
const display = {
    bounds: { x: -800, y: 100, width: 800, height: 600 },
    scaleFactor: 1.5,
};
const screenBoxes = [
    { id: "s1", x: -690, y: 220, width: 60, height: 30 },
    { id: "s2", x: -430, y: 220, width: 60, height: 30 },
];
function croppedInk(x: number, y: number, width: number, height: number) {
    return {
        x: (x - display.bounds.x) * display.scaleFactor - 20,
        y: (y - display.bounds.y) * display.scaleFactor - 20,
        width: width * display.scaleFactor + 40,
        height: height * display.scaleFactor + 40,
    };
}
it("locates a single written answer on either blank, including adjacent ink and scaled negative display origins", () => {
    const target = { ...twoBlankTarget, fieldBoxes: screenBoxes };
    expect(
        positionedWebAnswerField(
            target,
            display,
            croppedInk(-682, 225, 43, 19),
        ),
    ).toBe("s1");
    expect(
        positionedWebAnswerField(
            target,
            display,
            croppedInk(-425, 229, 46, 20),
        ),
    ).toBe("s2");
    expect(
        positionedWebAnswerField(
            target,
            display,
            croppedInk(-430, 264, 45, 20),
        ),
    ).toBe("s2");
    expect(
        positionedWebAnswerField(
            target,
            display,
            croppedInk(-688, 222, 304, 22),
        ),
    ).toBeUndefined();
    expect(
        positionedWebAnswerField(
            target,
            display,
            croppedInk(-552, 225, 28, 20),
        ),
    ).toBeUndefined();
    expect(
        positionedWebAnswerField(
            target,
            display,
            croppedInk(-430, 400, 45, 20),
        ),
    ).toBeUndefined();
    const column = {
        ...twoBlankTarget,
        fieldBoxes: [screenBoxes[0], { ...screenBoxes[1], x: -690, y: 370 }],
    };
    expect(
        positionedWebAnswerField(
            column,
            display,
            croppedInk(-681, 374, 43, 19),
        ),
    ).toBe("s2");
    expect(
        positionedWebAnswerField(
            column,
            display,
            croppedInk(-682, 225, 43, 170),
        ),
    ).toBeUndefined();
});

it.each(["s1", "s2"])(
    "reads only selected %s even when both blanks are empty",
    async (id) => {
        const result = {
            latex: "-3e^{-2t}",
            displayParts: [{ text: "-3e^{-2t}" }],
        };
        const readPlain = vi.fn().mockResolvedValue(result);
        const readFields = vi
            .fn()
            .mockResolvedValue([{ id, value: result.latex }]);
        const chooseField = vi.fn();
        const log = submissionLog();
        expect(
            await recognizeWebAnswers(
                twoBlankTarget,
                log,
                new AbortController().signal,
                readFields,
                readPlain,
                { preferredId: id, chooseField },
            ),
        ).toEqual([{ id, value: result.latex }]);
        expect(readFields).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                context: expect.objectContaining({ targetIds: [id] }),
            }),
        );
        expect(readPlain).toHaveBeenCalledTimes(1);
        expect(chooseField).not.toHaveBeenCalled();
        expect(log.partialTargetId).toBe(id);
    },
);

it.each(["latex", "calculatorCas", "calculatorDecimal"] as const)(
    "falls back to the ordinary single %s result without touching the other blank",
    async (mode) => {
        const readPlain = vi
            .fn()
            .mockResolvedValue({ latex: "8", displayParts: [{ text: "8" }] });
        const readFields = vi
            .fn()
            .mockRejectedValue(Error("fixture unable to map"));
        const log = submissionLog(mode);
        expect(
            await recognizeWebAnswers(
                twoBlankTarget,
                log,
                new AbortController().signal,
                readFields,
                readPlain,
                { preferredId: "s2" },
            ),
        ).toEqual([{ id: "s2", value: "8" }]);
        expect(readFields).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                context: expect.objectContaining({ targetIds: ["s2"] }),
            }),
        );
        expect(readPlain).toHaveBeenCalledTimes(1);
    },
);

it("retains complete batches written together near a single blank, even after a failed field mapping", async () => {
    const readFields = vi
        .fn()
        .mockRejectedValue(Error("fixture unable to map"));
    const readPlain = vi.fn().mockResolvedValue({
        latex: "12, 8",
        displayParts: [{ text: "12" }, { text: "8" }],
    });
    const log = submissionLog();
    expect(
        await recognizeWebAnswers(
            twoBlankTarget,
            log,
            new AbortController().signal,
            readFields,
            readPlain,
            { preferredId: "s1", guides: [["s1", 0, 0, 100, 100]] },
        ),
    ).toEqual([
        { id: "s1", value: "12" },
        { id: "s2", value: "8" },
    ]);
    expect(readFields.mock.calls[0][0].context.targetIds).toBeUndefined();
    expect(readPlain).toHaveBeenCalledTimes(1);
});

it("uses a unique guide for a single OCR entry when the cropped ink cannot provide a reliable position", async () => {
    const readFields = vi
        .fn()
        .mockRejectedValue(Error("fixture unable to map"));
    const readPlain = vi.fn().mockResolvedValue({ latex: "8" });
    const chooseField = vi.fn();
    expect(
        await recognizeWebAnswers(
            twoBlankTarget,
            submissionLog(),
            new AbortController().signal,
            readFields,
            readPlain,
            { guides: [["s2", 0, 0, 100, 100]], chooseField },
        ),
    ).toEqual([{ id: "s2", value: "8" }]);
    expect(chooseField).not.toHaveBeenCalled();
});

it("allows the user to disambiguate an unpositioned single answer and refuses to invent a destination", async () => {
    const readFields = vi
        .fn()
        .mockRejectedValue(Error("fixture unable to map"));
    const readPlain = vi.fn().mockResolvedValue({ latex: "8" });
    const chooseField = vi.fn().mockResolvedValue("s2");
    expect(
        await recognizeWebAnswers(
            twoBlankTarget,
            submissionLog(),
            new AbortController().signal,
            readFields,
            readPlain,
            { chooseField },
        ),
    ).toEqual([{ id: "s2", value: "8" }]);
    expect(chooseField).toHaveBeenCalledExactlyOnceWith(
        "8",
        twoBlankTarget.context.fields,
    );
    chooseField.mockResolvedValue(undefined);
    await expect(
        recognizeWebAnswers(
            twoBlankTarget,
            submissionLog(),
            new AbortController().signal,
            readFields,
            readPlain,
            { chooseField },
        ),
    ).rejects.toThrow(/对应的空位/);
});

it("still attempts exact single-field contextual recognition when ordinary OCR was unavailable", async () => {
    const readFields = vi
        .fn()
        .mockRejectedValueOnce(Error("fixture unable to map"))
        .mockResolvedValueOnce([{ id: "s2", value: "8" }]);
    const readPlain = vi.fn().mockRejectedValue(Error("fixture unreadable"));
    expect(
        await recognizeWebAnswers(
            twoBlankTarget,
            submissionLog(),
            new AbortController().signal,
            readFields,
            readPlain,
            { preferredId: "s2" },
        ),
    ).toEqual([{ id: "s2", value: "8" }]);
    expect(readFields.mock.calls[0][0].context.targetIds).toBeUndefined();
    expect(readFields.mock.calls[1][0].context.targetIds).toEqual(["s2"]);
});

it("uses the same single-blank resolver for ordinary recognition followed by fill", async () => {
    expect(
        await resolveCaptureResultAnswers(
            twoBlankTarget,
            { latex: "8" },
            { preferredId: "s2" },
        ),
    ).toEqual([{ id: "s2", value: "8" }]);
    expect(
        await resolveCaptureResultAnswers(
            twoBlankTarget,
            { latex: "12,8" },
            { preferredId: "s1" },
        ),
    ).toEqual([
        { id: "s1", value: "12" },
        { id: "s2", value: "8" },
    ]);
    expect(
        await resolveCaptureResultAnswers(
            twoBlankTarget,
            { latex: "8" },
            { chooseField: async () => "s1" },
        ),
    ).toEqual([{ id: "s1", value: "8" }]);
});
it("retries only the nearby blank when scratch work produces more than one OCR entry and whole-question matching fails", async () => {
    const readFields = vi
        .fn()
        .mockRejectedValueOnce(Error("fixture whole-question mismatch"))
        .mockResolvedValueOnce([{ id: "s2", value: "8" }]);
    const readPlain = vi.fn().mockResolvedValue({
        latex: "1+3, 2*4, 8",
        displayParts: [{ text: "1+3" }, { text: "2*4" }, { text: "8" }],
    });
    expect(
        await recognizeWebAnswers(
            twoBlankTarget,
            submissionLog(),
            new AbortController().signal,
            readFields,
            readPlain,
            { preferredId: "s2" },
        ),
    ).toEqual([{ id: "s2", value: "8" }]);
    expect(readFields.mock.calls[0][0].context.targetIds).toBeUndefined();
    expect(readFields.mock.calls[1][0].context.targetIds).toEqual(["s2"]);
});

it("uses an explicit target when only one of two dropdown blanks is annotated", async () => {
    const target = {
        ...twoBlankTarget,
        context: {
            question: "Choices [[s1]] [[s2]]",
            fields: twoBlankTarget.context.fields.map((field) => ({
                ...field,
                format: "dropdown" as const,
                options: ["o1", "o2"],
                optionLabels: ["7", "8"],
            })),
        },
    };
    const readPlain = vi.fn().mockResolvedValue({ latex: "8" });
    const readFields = vi.fn().mockResolvedValue([{ id: "s2", value: "o2" }]);
    expect(
        await recognizeWebAnswers(
            target,
            submissionLog(),
            new AbortController().signal,
            readFields,
            readPlain,
            { preferredId: "s2" },
        ),
    ).toEqual([{ id: "s2", value: "o2" }]);
    expect(readFields.mock.calls[0][0].context.targetIds).toEqual(["s2"]);
});
