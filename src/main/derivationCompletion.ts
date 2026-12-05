import { normalizeAcademyLatex } from "./mathAcademy";
import { calculateWhiteboardFormula } from "./whiteboardCalculator";

const number = String.raw`(?:\d{1,9}(?:\.\d{1,9})?|\.\d{1,9})`;
const letter = String.raw`(?:[A-Za-z]|\\(?:alpha|beta|gamma|delta|epsilon|theta|lambda|mu|rho|sigma|tau|phi|omega))`;
const atom = String.raw`(?:\\(?:dot|ddot)\{${letter}\}|${letter})(?:_\{(?:[0-9]{1,3}|[A-Za-z])\})?`;
const quantity = String.raw`(?:(${number})(?:\\(?:cdot|times)(?=${atom}))?)?(${atom})?`;
const plainTerm = new RegExp(`^${quantity}(?:/(${number}))?$`);
const stackedFraction = new RegExp(
    String.raw`^\\frac\{${quantity}\}\{(${number})\}(${atom})?$`,
);
const tokens = new RegExp(
    String.raw`\\frac\{\d+\}\{\d+\}|${atom}|${number}|[=+-]`,
    "g",
);

function notation(source: string) {
    return normalizeAcademyLatex(source)
        .replace(/([a-zA-Z])\u0307/g, "\\dot{$1}")
        .replace(/\\(d?dot)\s*([A-Za-z])/g, "\\$1{$2}")
        .replace(/_([0-9A-Za-z])(?![0-9A-Za-z])/g, "_{$1}")
        .replace(/\s+/g, "");
}

function terms(side: string) {
    const pieces = side.match(/[+-]?[^+-]+/g);
    if (!pieces || pieces.join("") !== side || pieces.length > 12) return;
    const result = [];
    for (const piece of pieces) {
        const unsigned = piece.replace(/^[+-]/, "");
        const match =
            plainTerm.exec(unsigned) ?? stackedFraction.exec(unsigned);
        if (!match) return;
        const [, coefficient, inside, denominator, outside] = match;
        if (!(coefficient || inside) || (inside && outside)) return;
        result.push({
            value: `${piece.startsWith("-") ? "-" : ""}(${coefficient || "1"})/${denominator || "1"}`,
            symbol: inside || outside || "",
        });
    }
    return result;
}

function typesetTerm(rational: string, symbol: string, first: boolean) {
    const match = /^(-?)(\d+)(?:\/([1-9]\d*))?$/.exec(rational);
    if (!match) return;
    const [, negative, numerator, denominator] = match;
    const coefficient = denominator
        ? `\\frac{${numerator}}{${denominator}}`
        : symbol && numerator === "1"
          ? ""
          : numerator;
    return (negative || (first ? "" : "+")) + coefficient + symbol;
}

export async function derivationSuffix(
    previous: string,
    written: string,
    calculation?: string,
) {
    if (
        typeof previous !== "string" ||
        typeof written !== "string" ||
        !written.trim() ||
        previous.length > 400 ||
        written.length > 400
    )
        return null;
    if (
        typeof calculation === "string" &&
        calculation.length <= 400 &&
        written.trimEnd().endsWith("=") &&
        !/[=;]/.test(calculation)
    ) {
        try {
            return await calculateWhiteboardFormula(
                calculation,
                false,
                undefined,
                true,
            );
        } catch {
            // Context-dependent and unsupported expressions can still use the recognized continuation.
        }
    }
    const sides = notation(previous).split("=");
    if (sides.length !== 2) return null;
    const left = terms(sides[0]);
    const right = terms(sides[1]);
    if (!left?.[0]?.symbol || !right) return null;
    const prefix = notation(written);
    const head = left[0];
    const nextSign = left.length === 1 ? "=" : "[+-]";
    // A bare letter could still acquire an accent, subscript or a coefficient.
    if (
        !prefix.startsWith(head.symbol) ||
        !new RegExp(`^${nextSign}`).test(prefix.slice(head.symbol.length))
    )
        return null;
    try {
        const divisor = await calculateWhiteboardFormula(head.value, false);
        if (
            divisor === "0" ||
            divisor === "1" ||
            !/^-?\d+(?:\/[1-9]\d*)?$/.test(divisor)
        )
            return null;
        const format = async (side: typeof left) => {
            const parts = await Promise.all(
                side.map(async (term, index) => {
                    const ratio = await calculateWhiteboardFormula(
                        `(${term.value})/(${divisor})`,
                        false,
                    );
                    return typesetTerm(ratio, term.symbol, index === 0);
                }),
            );
            return parts.every((part) => part !== undefined)
                ? parts.join("")
                : null;
        };
        const [lhs, rhs] = await Promise.all([format(left), format(right)]);
        if (!lhs || !rhs) return null;
        const full = `${lhs}=${rhs}`;
        const parts = full.match(tokens);
        if (!parts || parts.join("") !== full) return null;
        let consumed = 0;
        for (const part of parts) {
            consumed += part.length;
            if (consumed >= prefix.length) break;
        }
        if (consumed !== prefix.length || !full.startsWith(prefix)) return null;
        return full.slice(consumed) || null;
    } catch {
        // A zero denominator or unsupported exact expression has no suggestion.
        return null;
    }
}
