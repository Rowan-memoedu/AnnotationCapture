// Only the packaged extension receives this command. Never load a script
// in the page being annotated, or expose MathJax as a web-accessible page.
type FormulaWindow = Window & {
    renderFormula?(latex: string, color: string): Promise<string>;
};

function load(file: "render" | "startup") {
    return new Promise<void>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = `./mathjax/${file}.js`;
        script.onload = () => resolve();
        script.onerror = () => reject(Error("Typesetter unavailable"));
        document.head.append(script);
    });
}

let renderer: Promise<void> | undefined;
export async function prepareTypeset() {
    if (location.protocol !== "chrome-extension:") return;
    renderer ??= load("render")
        .then(() => load("startup"))
        .catch((error) => {
            renderer = undefined;
            throw error;
        });
    await renderer;
}

export async function typesetPreview(latex: string) {
    if (
        location.protocol !== "chrome-extension:" ||
        typeof latex !== "string" ||
        !latex.trim() ||
        latex.length > 4000
    )
        throw Error("Invalid preview");
    await prepareTypeset();
    const render = (window as FormulaWindow).renderFormula;
    if (!render) throw Error("Typesetter unavailable");
    return render(latex, "#000000");
}
