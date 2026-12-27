import { view } from "dkh-ui";
import type { FormulaDisplayPart, FormulaFont } from "../../../lib/annotation";
import { invoke } from "../../../lib/annotationIpc";
import { t } from "../../../lib/translate/translate";
import { renderResultPart } from "./renderResultPart";

export function recognitionPreview(
    parts: FormulaDisplayPart[],
    font: FormulaFont = "stix2",
) {
    const preview = view().class("ac-recognition-preview");
    for (const { text, latex } of parts) {
        const entry = view().addInto(preview);
        renderResultPart(
            entry.el,
            { text, latex },
            (source) => invoke("typeset", source, font, "#000000"),
            t,
        );
    }
    return preview;
}
