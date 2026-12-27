import type { FormulaDisplayPart } from "../../../lib/annotation";

// Treat the typesetter's SVG strictly as an image. Never put recognition
// output into the host DOM as HTML, markup or an executable document.
export function renderResultPart(
    entry: HTMLElement,
    { text, latex }: FormulaDisplayPart,
    typeset: (source: string) => Promise<string>,
    t: (label: string) => string,
) {
    if (!latex) {
        entry.textContent = text;
        return;
    }
    entry.textContent = t("正在排版公式…");
    void typeset(latex)
        .then((svg) => {
            const { documentElement: image } = new DOMParser().parseFromString(
                svg,
                "image/svg+xml",
            );
            if (!(image instanceof SVGSVGElement)) throw Error();
            const box = image.viewBox.baseVal;
            const width = box.width || Number(image.getAttribute("width"));
            const height = box.height || Number(image.getAttribute("height"));
            if (!(width > 0 && height > 0)) throw Error();
            entry.classList.add("ac-recognition-math");
            entry.setAttribute("role", "img");
            entry.setAttribute("aria-label", text);
            entry.style.width = `${width / 850}em`;
            entry.style.aspectRatio = `${width} / ${height}`;
            entry.style.maskImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
            entry.textContent = "";
        })
        .catch(() => {
            entry.textContent = text;
            entry.title = t("公式无法排版");
        });
}
