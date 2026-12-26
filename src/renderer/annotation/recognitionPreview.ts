import { view } from "dkh-ui";
import type { FormulaDisplayPart, FormulaFont } from "../../../lib/annotation";
import { invoke } from "../../../lib/annotationIpc";
import { t } from "../../../lib/translate/translate";

export function recognitionPreview(
    parts: FormulaDisplayPart[],
    font: FormulaFont = "stix2",
) {
    const preview = view().class("ac-recognition-preview");
    for (const { text, latex } of parts) {
        const entry = view().addInto(preview);
        if (!latex) {
            entry.el.textContent = text;
            continue;
        }
        entry.el.textContent = t("正在排版公式…");
        void invoke("typeset", latex, font, "#000000")
            .then((svg) => {
                const { documentElement: image } =
                    new DOMParser().parseFromString(svg, "image/svg+xml");
                const width = Number(image.getAttribute("width"));
                const height = Number(image.getAttribute("height"));
                if (!(width > 0 && height > 0)) throw Error();
                entry.el.classList.add("ac-recognition-math");
                entry.el.setAttribute("role", "img");
                entry.el.setAttribute("aria-label", text);
                entry.el.style.width = `${width / 850}em`;
                entry.el.style.aspectRatio = `${width} / ${height}`;
                entry.el.style.maskImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
                entry.el.textContent = "";
            })
            .catch(() => {
                entry.el.textContent = text;
                entry.el.title = t("公式无法排版");
            });
    }
    return preview;
}
