import type { FormulaFont } from "./annotation";

export function validateTypeset(
    latex: string,
    font: FormulaFont,
    color: string,
) {
    if (typeof latex !== "string" || !latex.trim() || latex.length > 4000)
        throw new Error("公式须为 1 到 4000 字符");
    if (!["stix2", "newcm"].includes(font) || !/^#[a-f0-9]{6}$/i.test(color))
        throw new Error("公式字体或颜色无效");
    if (
        /\\(?:def|gdef|edef|xdef|let|futurelet|newcommand|renewcommand|providecommand|require|href|url|html\w*|style|class|cssId|includegraphics|unicode)\b/i.test(
            latex,
        )
    )
        throw new Error("公式包含不支持的命令");
}
