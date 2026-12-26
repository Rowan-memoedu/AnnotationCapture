import {
    type FormulaResult,
    type RecognizedWebAnswer,
    type WebAnswerImageBox,
    type WebAnswerLog,
    webAnswerFieldTargets,
} from "../../lib/annotation";
import { mathAcademyOutput, normalizeAcademyLatex } from "./mathAcademy";
import type { WebAnswerTarget } from "./webAnswerBridge";
import { calculateWhiteboardFormula } from "./whiteboardCalculator";

export function selectWebAnswerFields(
    target: Pick<WebAnswerTarget, "context" | "fieldBoxes" | "partial">,
    guides: WebAnswerImageBox[],
) {
    const { context } = target;
    if (!target.partial) return { context, guides };
    const empty = context.fields.filter((field) => !field.current);
    const guidedIds = new Set(guides.map(([id]) => id));
    const guided = context.fields.filter((field) => guidedIds.has(field.id));
    const targets =
        empty.length < context.fields.length && guided.length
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
            ...context,
            question,
            ...(ids.size === empty.length &&
            empty.every(({ id }) => ids.has(id))
                ? {}
                : { targetIds: [...ids] }),
        },
        guides: guides.filter(([id]) => ids.has(id)),
    };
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
    const parts = result.displayParts?.map((part) => part.text) ?? [
        result.latex,
    ];
    const values =
        parts.length === 1 && fields.length > 1
            ? splitEntries(parts[0])
            : parts;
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
    target: Pick<WebAnswerTarget, "siteId" | "context" | "partial">,
    log: WebAnswerLog,
    signal: AbortSignal,
    readFields: () => Promise<RecognizedWebAnswer[]>,
    readPlain: () => Promise<Pick<FormulaResult, "latex" | "displayParts">>,
) {
    const elapsed = { recognition: 0, conversion: 0 };
    log.elapsedMs = elapsed;
    const started = performance.now();
    try {
        try {
            log.recognized = await readFields();
        } finally {
            elapsed.recognition = performance.now() - started;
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
            elapsed.conversion = performance.now() - conversionStarted;
        }
    } catch (error) {
        signal.throwIfAborted();
        if (
            target.siteId !== "math-academy" ||
            !target.context.fields.length ||
            target.context.fields.some(
                (field) => field.format !== "latex" && field.format !== "text",
            )
        )
            throw error;
        log.fieldRecognitionError =
            error instanceof Error ? error.message : String(error);
        const fallbackStarted = performance.now();
        try {
            log.plainRecognition = await readPlain();
        } finally {
            elapsed.recognition += performance.now() - fallbackStarted;
        }
        signal.throwIfAborted();
        const conversionStarted = performance.now();
        try {
            return captureResultAnswers(target, log.plainRecognition);
        } finally {
            elapsed.conversion += performance.now() - conversionStarted;
        }
    }
}
