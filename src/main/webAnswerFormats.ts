import type {
    RecognizedWebAnswer,
    WebAnswerImageBox,
} from "../../lib/annotation";
import { normalizeAcademyLatex } from "./mathAcademy";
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
