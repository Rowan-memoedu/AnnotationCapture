import {
    type FormulaResult,
    inkCropPadding,
    type PixelRect,
    type RecognizedWebAnswer,
    type WebAnswerImageBox,
    type WebAnswerLog,
    type WebQuestionContext,
    webAnswerFieldTargets,
} from "../../lib/annotation";
import { mathAcademyOutput, normalizeAcademyLatex } from "./mathAcademy";
import type { WebAnswerTarget } from "./webAnswerBridge";
import { calculateWhiteboardFormula } from "./whiteboardCalculator";

export function selectWebAnswerFields(
    target: Pick<WebAnswerTarget, "context" | "fieldBoxes" | "partial">,
    guides: WebAnswerImageBox[],
    selectedId?: string,
) {
    const { context } = target;
    if (!target.partial) return { context, guides };
    const { targetIds: _targetIds, ...baseContext } = context;
    const empty = context.fields.filter((field) => !field.current);
    const guidedIds = new Set(guides.map(([id]) => id));
    const guided = context.fields.filter((field) => guidedIds.has(field.id));
    const targets = selectedId
        ? context.fields.filter((field) => field.id === selectedId)
        : context.targetIds
          ? webAnswerFieldTargets(context)
          : empty.length < context.fields.length && guided.length
            ? guided
            : empty.length
              ? empty
              : context.fields;
    const ids = new Set(targets.map((field) => field.id));
    const boxes = (target.fieldBoxes ?? []).filter((box) => ids.has(box.id));
    let question = context.question;
    if (boxes.length === targets.length) {
        const left = Math.min(...boxes.map((box) => box.x));
        const top = Math.min(...boxes.map((box) => box.y));
        const span = Math.max(
            ...boxes.map((box) => box.x + box.width - left),
            ...boxes.map((box) => box.y + box.height - top),
        );
        if (span > 0) {
            const positions = boxes.map((box) => [
                box.id,
                Math.round((1000 * (box.x + box.width / 2 - left)) / span),
                Math.round((1000 * (box.y + box.height / 2 - top)) / span),
            ]);
            const layout =
                "\nVisible empty control centers [id,x,y], measured right and down at a common scale: " +
                JSON.stringify(positions) +
                ". Separate handwritten entries may be written directly at these positions. Match their relative positions to the controls. A complete handwritten expression can also be mapped using the template.";
            if (question.length + layout.length <= 16000) question += layout;
        }
    }
    return {
        context: {
            ...baseContext,
            question,
            ...(ids.size === empty.length &&
            empty.every(({ id }) => ids.has(id))
                ? {}
                : { targetIds: [...ids] }),
        },
        guides: guides.filter(([id]) => ids.has(id)),
    };
}

// Use the un-clipped screen coordinates of all controls, including those just
// outside the ink crop. A single control is selected only when the entire ink
// lies clearly on its side of the neighboring controls and is close to it.
export function positionedWebAnswerField(
    target: Pick<WebAnswerTarget, "context" | "fieldBoxes" | "partial">,
    display: { bounds: PixelRect; scaleFactor: number },
    rect: PixelRect,
) {
    if (
        !target.partial ||
        target.context.fields.length < 2 ||
        target.context.fields.some((field) => field.format === "choice")
    )
        return undefined;
    const boxes = target.context.fields.map((field) =>
        target.fieldBoxes?.find((box) => box.id === field.id),
    );
    if (boxes.some((box) => !box || box.width <= 0 || box.height <= 0))
        return undefined;
    const fields = boxes.filter((box) => box !== undefined);
    const { bounds, scaleFactor } = display;
    const left = bounds.x + (rect.x + inkCropPadding) / scaleFactor;
    const top = bounds.y + (rect.y + inkCropPadding) / scaleFactor;
    const right =
        left + Math.max(1, rect.width - 2 * inkCropPadding) / scaleFactor;
    const bottom =
        top + Math.max(1, rect.height - 2 * inkCropPadding) / scaleFactor;
    const distance = (x: number, y: number, box: PixelRect) =>
        Math.hypot(
            Math.max(0, box.x - x, x - box.x - box.width),
            Math.max(0, box.y - y, y - box.y - box.height),
        );
    const center = [(left + right) / 2, (top + bottom) / 2] as const;
    const nearest = [...fields].sort(
        (a, b) => distance(...center, a) - distance(...center, b),
    )[0];
    const close = Math.hypot(
        Math.max(0, nearest.x - right, left - nearest.x - nearest.width),
        Math.max(0, nearest.y - bottom, top - nearest.y - nearest.height),
    );
    if (close > Math.max(24, nearest.height * 2)) return undefined;
    const corners = [
        [left, top],
        [right, top],
        [left, bottom],
        [right, bottom],
        center,
    ] as const;
    const margin = Math.max(4, nearest.height * 0.15);
    return corners.every(([x, y]) =>
        fields.every(
            (box) =>
                box.id === nearest.id ||
                distance(x, y, box) - distance(x, y, nearest) >= margin,
        ),
    )
        ? nearest.id
        : undefined;
}

// Plain OCR may return a single line. Keep commas inside coordinates,
// grouped LaTeX and spacing commands intact.
function splitEntries(text: string) {
    const entries: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === "\\" && !["{", "}"].includes(text[i + 1])) {
            i++;
        } else if ("([{".includes(text[i])) {
            depth++;
        } else if (")]}".includes(text[i])) {
            depth--;
        } else if (!depth && ",，".includes(text[i])) {
            entries.push(text.slice(start, i));
            start = i + 1;
        }
    }
    return [...entries, text.slice(start)];
}

function captureResultValues(
    result: Pick<FormulaResult, "latex" | "displayParts">,
    split: boolean,
) {
    const parts = result.displayParts?.map((part) => part.text) ?? [
        result.latex,
    ];
    return parts.length === 1 && split ? splitEntries(parts[0]) : parts;
}

export function captureResultAnswers(
    target: Pick<WebAnswerTarget, "siteId" | "context" | "partial">,
    result: Pick<FormulaResult, "latex" | "displayParts">,
) {
    const { fields } = target.context;
    if (
        target.siteId !== "math-academy" ||
        !fields.length ||
        fields.some((f) => f.format !== "latex" && f.format !== "text")
    )
        throw Error("填入仅适用于 Math Academy 的公式框或文本框");
    const empty = fields.filter((f) => !f.current);
    const values = captureResultValues(result, fields.length > 1);
    const targets = target.context.targetIds
        ? webAnswerFieldTargets(target.context)
        : target.partial && values.length === fields.length
          ? fields
          : empty;
    if (
        !values.length ||
        values.length !== targets.length ||
        values.some((value) => !value.trim())
    )
        throw Error("识别结果与答题框数量不匹配，请框选全部空框的答案后重试");
    return targets.map(({ id, format }, index) => {
        const value = values[index].trim();
        return {
            id,
            value: format === "latex" ? mathAcademyOutput(value) : value,
        };
    });
}

function supportsPartialAnswers(
    target: Pick<WebAnswerTarget, "siteId" | "context" | "partial">,
) {
    return (
        target.siteId === "math-academy" &&
        target.partial &&
        target.context.fields.length > 1 &&
        target.context.fields.every(
            (field) => field.format === "latex" || field.format === "text",
        )
    );
}

type PartialAnswerOptions = {
    preferredId?: string;
    chooseField?: (
        value: string,
        fields: WebQuestionContext["fields"],
    ) => Promise<string | undefined>;
};

export async function resolveCaptureResultAnswers(
    target: Pick<WebAnswerTarget, "siteId" | "context" | "partial">,
    result: Pick<FormulaResult, "latex" | "displayParts">,
    options: PartialAnswerOptions = {},
) {
    const values = captureResultValues(result, true);
    if (
        !supportsPartialAnswers(target) ||
        target.context.targetIds?.length === 1 ||
        values.length !== 1 ||
        !values[0].trim()
    )
        return captureResultAnswers(target, result);
    const fields = target.context.fields;
    if (
        !options.preferredId &&
        webAnswerFieldTargets(target.context).length === 1
    )
        return captureResultAnswers(target, result);
    const id =
        options.preferredId ?? (await options.chooseField?.(values[0], fields));
    if (!id || !fields.some((field) => field.id === id))
        throw Error("请确认这条手写答案对应的空位后重试");
    return captureResultAnswers(
        { ...target, context: { ...target.context, targetIds: [id] } },
        result,
    );
}

export function formatWebAnswers(
    target: Pick<WebAnswerTarget, "siteId" | "context">,
    answers: RecognizedWebAnswer[],
) {
    if (target.siteId !== "math-academy") return answers;
    const formulaIds = new Set(
        target.context.fields
            .filter((field) => field.format === "latex")
            .map((field) => field.id),
    );
    return answers.map((answer) =>
        formulaIds.has(answer.id)
            ? { ...answer, value: normalizeAcademyLatex(answer.value) }
            : answer,
    );
}

export async function calculateWebAnswers(
    target: Pick<WebAnswerTarget, "siteId" | "context">,
    answers: RecognizedWebAnswer[],
    decimalPlaces?: number,
) {
    const fields = new Map(
        target.context.fields.map((field) => [field.id, field]),
    );
    const converted = await Promise.all(
        answers.map(async ({ id, value, calculation }) => ({
            id,
            value: calculation
                ? await calculateWhiteboardFormula(
                      calculation,
                      true,
                      decimalPlaces,
                      fields.get(id)?.format === "latex",
                  )
                : value,
        })),
    );
    return formatWebAnswers(target, converted);
}

export async function recognizeWebAnswers(
    target: Pick<
        WebAnswerTarget,
        "siteId" | "context" | "fieldBoxes" | "partial"
    >,
    log: WebAnswerLog,
    signal: AbortSignal,
    readFields: (
        selection: ReturnType<typeof selectWebAnswerFields>,
    ) => Promise<RecognizedWebAnswer[]>,
    readPlain: () => Promise<Pick<FormulaResult, "latex" | "displayParts">>,
    options: PartialAnswerOptions & { guides?: WebAnswerImageBox[] } = {},
) {
    const elapsed = { recognition: 0, conversion: 0 };
    log.elapsedMs = elapsed;
    const guides = options.guides ?? [];
    let selection = selectWebAnswerFields(target, guides);
    const fields = target.context.fields;
    const supportsPlain =
        target.siteId === "math-academy" &&
        fields.length > 0 &&
        fields.every(
            (field) => field.format === "latex" || field.format === "text",
        );
    const supportsPartial =
        target.siteId === "math-academy" &&
        target.partial &&
        fields.length > 1 &&
        fields.every((field) => field.format !== "choice");
    const preferredId = options.preferredId;
    let plainReading:
        | Promise<Pick<FormulaResult, "latex" | "displayParts">>
        | undefined;
    function plain() {
        plainReading ??= (async () => {
            const started = performance.now();
            try {
                log.plainRecognition = await readPlain();
                signal.throwIfAborted();
                return log.plainRecognition;
            } finally {
                elapsed.recognition += performance.now() - started;
            }
        })();
        return plainReading;
    }
    function singleTarget(id: string) {
        if (!fields.some((field) => field.id === id))
            throw Error("未能确定对应答题框");
        log.partialTargetId = id;
        return selectWebAnswerFields(target, guides, id);
    }
    // A nearby blank alone is insufficient when several complete answers were
    // written together. Count the independent OCR results before narrowing.
    const initialIds = webAnswerFieldTargets(selection.context).map(
        (field) => field.id,
    );
    if (
        supportsPartial &&
        preferredId &&
        (initialIds.length !== 1 || initialIds[0] !== preferredId)
    ) {
        try {
            const result = await plain();
            const entries = captureResultValues(result, true);
            if (entries.length === 1 && entries[0].trim())
                selection = singleTarget(preferredId);
        } catch {
            signal.throwIfAborted();
            if (initialIds.length === 1 && initialIds[0] !== preferredId)
                selection = singleTarget(preferredId);
        }
    }
    async function fieldAttempt(
        selected: ReturnType<typeof selectWebAnswerFields>,
    ) {
        log.fieldBoxes = selected.guides;
        log.targetIds = selected.context.targetIds;
        const started = performance.now();
        try {
            log.recognized = await readFields(selected);
        } finally {
            elapsed.recognition += performance.now() - started;
        }
        signal.throwIfAborted();
        const conversionStarted = performance.now();
        try {
            return log.mode === "latex"
                ? formatWebAnswers(target, log.recognized)
                : await calculateWebAnswers(
                      target,
                      log.recognized,
                      log.decimalPlaces,
                  );
        } finally {
            elapsed.conversion += performance.now() - conversionStarted;
        }
    }
    try {
        return await fieldAttempt(selection);
    } catch (error) {
        signal.throwIfAborted();
        log.fieldRecognitionError =
            error instanceof Error ? error.message : String(error);
        const uniqueGuide = guides.length === 1 ? guides[0][0] : undefined;
        const localId = preferredId ?? uniqueGuide;
        if (!supportsPlain) {
            if (
                supportsPartial &&
                localId &&
                webAnswerFieldTargets(selection.context).length > 1
            )
                return fieldAttempt(singleTarget(localId));
            throw error;
        }
        let result: Pick<FormulaResult, "latex" | "displayParts">;
        try {
            result = await plain();
        } catch (plainError) {
            signal.throwIfAborted();
            if (
                supportsPartial &&
                localId &&
                webAnswerFieldTargets(selection.context).length > 1
            )
                return fieldAttempt(singleTarget(localId));
            throw plainError;
        }
        signal.throwIfAborted();
        const conversionStarted = performance.now();
        try {
            const chosen = { ...target, context: selection.context };
            try {
                const answers = await resolveCaptureResultAnswers(
                    chosen,
                    result,
                    {
                        preferredId: localId,
                        chooseField: options.chooseField,
                    },
                );
                signal.throwIfAborted();
                if (
                    supportsPartial &&
                    answers.length === 1 &&
                    webAnswerFieldTargets(selection.context).length > 1
                )
                    log.partialTargetId = answers[0].id;
                return answers;
            } catch (mappingError) {
                signal.throwIfAborted();
                const values = captureResultValues(result, true);
                if (
                    supportsPartial &&
                    localId &&
                    values.length > 1 &&
                    webAnswerFieldTargets(selection.context).length > 1
                )
                    return fieldAttempt(singleTarget(localId));
                throw mappingError;
            }
        } finally {
            elapsed.conversion += performance.now() - conversionStarted;
        }
    }
}
