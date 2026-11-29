import type { RecognizedWebAnswer } from "../../lib/annotation";
import { normalizeAcademyLatex } from "./mathAcademy";
import type { WebAnswerTarget } from "./webAnswerBridge";
import { calculateWhiteboardFormula } from "./whiteboardCalculator";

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
