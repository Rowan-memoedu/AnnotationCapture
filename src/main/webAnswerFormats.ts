import type { WebAnswer } from "../../lib/annotation";
import { normalizeAcademyLatex } from "./mathAcademy";
import type { WebAnswerTarget } from "./webAnswerBridge";

export function formatWebAnswers(
    target: Pick<WebAnswerTarget, "siteId" | "context">,
    answers: WebAnswer[],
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
