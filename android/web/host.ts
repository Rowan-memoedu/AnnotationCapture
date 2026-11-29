import type {
    FormulaFont,
    PublicConfig,
    OutputFormat,
    AcademyContext,
} from "../../lib/annotation";
import { capturePreferences } from "../../lib/capturePreferences";
import { validateTypeset } from "../../lib/validateTypeset";
import { mathAcademyOutput } from "../../src/main/mathAcademy";
import { gateway } from "./gateway";
import { native } from "./native";

declare const __PRODUCT__: string;
const config: PublicConfig = {
    archiveRoot: "Archive",
    ...capturePreferences(),
    archiveRetentionDays: 0,
    ...JSON.parse(localStorage.getItem("capture-config") || "{}"),
    version: __PRODUCT__,
};
export const auth = gateway(() => config);
const running = new Map<string, AbortController>();
let typesetter:
    | { font: FormulaFont; frame: HTMLIFrameElement; ready: Promise<void> }
    | undefined;
async function typeset(latex: string, font: FormulaFont, color: string) {
    validateTypeset(latex, font, color);
    if (typesetter?.font !== font) {
        typesetter?.frame.remove();
        const frame = document.createElement("iframe");
        frame.hidden = true;
        const ready = new Promise<void>((resolve, reject) => {
            frame.onload = () => resolve();
            frame.onerror = () => reject(Error("无法加载公式字体"));
        });
        frame.src = "./mathjax/index.html?font=" + font;
        document.body.append(frame);
        typesetter = { font, frame, ready };
    }
    const { frame, ready } = typesetter;
    await ready;
    return (frame.contentWindow as any).renderFormula(latex, color);
}

async function recognize(
    png: string,
    format: OutputFormat,
    signal: AbortSignal,
) {
    const provider = auth.provider();
    if (!provider) throw Error("请先在批注工具首页使用邀请码登录");
    const calculator = format === "calculator" || format === "calculatorCas";
    const requestFormat = calculator
        ? "calculator"
        : format === "mathAcademy"
          ? "latex"
          : format;
    const result = await provider.recognize(png, signal, requestFormat);
    if (format === "mathAcademy")
        result.latex = mathAcademyOutput(result.latex);
    if (calculator) {
        if (result.calculatorSupported === false)
            throw Error("计算器暂不支持这种写法");
        const url = new URL("./calculator/calculator-engine.js", location.href)
            .href;
        const engine = await import(/* @vite-ignore */ url);
        const { text, nonZero } = await engine.calculateSelectedFormula({
            expression: result.latex,
            cas: format === "calculatorCas",
        });
        const conditions = nonZero?.map(
            (value: string) => "(" + value + ") ≠ 0",
        );
        result.latex = conditions?.length
            ? text + "（当 " + conditions.join("，") + "）"
            : text;
    }
    return result;
}

export async function invoke(key: string, ...args: any[]): Promise<any> {
    switch (key) {
        case "captureConfig":
            return config;
        case "state":
            return { config, login: auth.public() };
        case "configure":
            Object.assign(config, args[0]);
            localStorage.setItem("capture-config", JSON.stringify(config));
            return config;
        case "captureVisibility":
            return; // The same foreground Activity keeps the retryable canvas alive.
        case "detectWhitespace":
            return auth.detectWhitespace(
                args[0],
                config.whiteboard,
                AbortSignal.timeout(13000),
            );
        case "typeset":
            return typeset(args[0], args[1], args[2]);
        case "inkRecognize": {
            const controller = new AbortController();
            running.set(args[0], controller);
            const timer = setTimeout(() => controller.abort(), 90000);
            try {
                return await recognize(args[1], "latex", controller.signal);
            } finally {
                clearTimeout(timer);
                running.delete(args[0]);
            }
        }
        case "inkCancel":
            return running.get(args[0])?.abort();
        case "formula": {
            const input = args[0];
            const result = await recognize(
                input.png,
                input.outputFormat || config.outputFormat,
                AbortSignal.timeout(90000),
            );
            await native("formulaResult", input.archiveId, input.png, result);
            return result;
        }
        case "academyTarget":
            return (await native("academyBinding")).reason || "";
        case "academyLayout":
            return (await native("academyBinding")).fieldBoxes || [];
        case "academyFill": {
            const target = await native("academyBinding");
            if (target.reason || !target.token)
                throw Error(target.reason || "请重新进入原题");
            const context: AcademyContext = target.context;
            if (args[1])
                context.question =
                    "Each printed label (s1, s2, etc.) identifies the target field. Transcribe only the handwriting beside each label into that field.\n" +
                    context.question;
            const answers = await auth.recognizeFields(
                args[0],
                context,
                AbortSignal.timeout(90000),
            );
            return native("academyFill", target.token, answers);
        }
        case "academyRetryAvailable":
            return;
        case "archive":
            return native("archive", args[0]);
        default:
            throw Error("无法执行批注操作 " + key);
    }
}
