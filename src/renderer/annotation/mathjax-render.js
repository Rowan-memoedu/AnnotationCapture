const font =
    new URLSearchParams(location.search).get("font") === "newcm"
        ? "newcm"
        : "stix2";
window.MathJax = {
    loader: {
        load: ["input/tex-base", "[tex]/ams", "output/svg"],
        paths: {
            "mathjax-stix2": new URL("./stix2", document.currentScript.src)
                .href,
            "mathjax-newcm": new URL("./newcm", document.currentScript.src)
                .href,
        },
    },
    startup: { typeset: false },
    // Only the resulting SVG is used. Do not inject MathJax page styles.
    options: { renderActions: { styles: [] } },
    tex: {
        packages: ["base", "ams"],
        maxBuffer: 4000,
        maxMacros: 1000,
        // The result card owns the per-entry fallback, including errors.
        formatError: (_jax, error) => {
            throw error;
        },
    },
    svg: {
        font: `[mathjax-${font}]`,
        fontCache: "none",
        mtextInheritFont: false,
        merrorInheritFont: false,
    },
};
window.renderFormula = async (latex, color) => {
    await MathJax.startup.promise;
    const container = await MathJax.tex2svgPromise(latex, { display: true });
    const svg = container.querySelector("svg");
    if (
        !svg ||
        svg.querySelector('[data-mml-node="merror"],text,foreignObject,image,a')
    )
        throw new Error("公式无法排版，请检查 LaTeX 或使用支持的数学符号");
    const box = svg.viewBox.baseVal;
    if (
        !box.width ||
        !box.height ||
        svg.querySelectorAll("path").length > 10000
    )
        throw new Error("公式尺寸或复杂度无效");
    svg.setAttribute("width", String(box.width));
    svg.setAttribute("height", String(box.height));
    const result = svg.outerHTML.replace(/currentColor/g, color);
    if (/(?:href|src)=|<use\b/i.test(result) || result.length > 4000000)
        throw new Error("公式含有不支持的资源");
    return result;
};
