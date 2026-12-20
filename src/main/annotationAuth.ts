import { createHash } from "node:crypto";
import {
    type LoginSession,
    type LoginState,
    type OcrProvider,
    ocrProviders,
    type RecognizedWebAnswer,
    type WebAnswerImageBox,
    type WebQuestionContext,
    webAnswerFieldTargets,
} from "../../lib/annotation";
import {
    type WhiteboardDetection,
    type WhiteboardSettings,
    whiteboardRects,
} from "../../lib/whiteboard";
import type { AnnotationConfig } from "./annotationConfig";
import { type FormulaProvider, normalizeOutput } from "./formulaProvider";

export const serviceUrl =
    process.env.ANNOTATION_SERVICE_URL ||
    "https://124.221.144.155/annotationcapture/api";

type SessionStore = Pick<
    AnnotationConfig,
    "session" | "saveSession" | "clearSession"
> &
    Partial<Pick<AnnotationConfig, "public">>;

function advertisedOcrProviders(input: unknown) {
    return Array.isArray(input)
        ? ocrProviders.filter((provider) => input.includes(provider))
        : undefined;
}

export class AnnotationAuth {
    private state: LoginState;
    private loginRevision = 0;
    private whitespaceCache = new Map<
        string,
        { expires: number; result: Promise<WhiteboardDetection> }
    >();
    constructor(
        private config: SessionStore,
        private changed: () => void,
        private baseUrl = serviceUrl,
        private request: (
            url: string,
            options: RequestInit,
        ) => Promise<Response> = fetch,
    ) {
        const session = config.session();
        this.state = {
            loggedIn: !!session,
            verified: false,
            label: session?.label || "",
            providerReady: false,
            message: session
                ? "正在验证登录状态…"
                : "填写邀请码登录后即可识别公式",
        };
        const url = new URL(baseUrl);
        if (
            url.protocol !== "https:" &&
            !(
                url.protocol === "http:" &&
                ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
            )
        )
            throw new Error("登录服务必须使用 HTTPS");
    }
    public(): LoginState {
        return { ...this.state };
    }
    async login(inviteCode: string) {
        const revision = ++this.loginRevision;
        if (
            typeof inviteCode !== "string" ||
            !inviteCode.trim() ||
            inviteCode.length > 256
        )
            throw new Error("请填写有效邀请码");
        const response = await this.request(`${this.baseUrl}/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ inviteCode: inviteCode.trim() }),
            signal: AbortSignal.timeout(15000),
            redirect: "error",
        });
        if (!response.ok)
            throw new Error(
                response.status === 401
                    ? "邀请码无效或已停用"
                    : response.status === 429
                      ? "登录尝试过于频繁，请稍后重试"
                      : "登录服务暂时不可用",
            );
        const value = (await response.json()) as LoginSession & {
            providerReady?: boolean;
            ocrProviders?: unknown;
        };
        if (
            !value ||
            !/^[A-Za-z0-9_-]{32,256}$/.test(value.token) ||
            typeof value.accountId !== "string" ||
            typeof value.label !== "string" ||
            value.label.length > 100
        )
            throw new Error("登录服务返回无效数据");
        if (revision !== this.loginRevision)
            throw new Error("登录状态已变化，请重新登录");
        this.config.saveSession({
            token: value.token,
            accountId: value.accountId,
            label: value.label,
        });
        this.state = {
            loggedIn: true,
            verified: true,
            label: value.label,
            providerReady: value.providerReady === true,
            ocrProviders: advertisedOcrProviders(value.ocrProviders),
            message: value.providerReady
                ? "已登录，识别服务可用"
                : "已登录，统一 API 待配置",
        };
        this.changed();
        return this.public();
    }
    logout() {
        this.loginRevision++;
        this.config.clearSession();
        this.state = {
            loggedIn: false,
            verified: false,
            label: "",
            providerReady: false,
            message: "已退出登录；截图和归档仍可使用",
        };
        this.changed();
        return this.public();
    }
    async refresh() {
        const session = this.config.session();
        if (!session) return this.public();
        try {
            const response = await this.request(`${this.baseUrl}/session`, {
                headers: { Authorization: `Bearer ${session.token}` },
                signal: AbortSignal.timeout(15000),
                redirect: "error",
            });
            if (this.config.session()?.token !== session.token)
                return this.public();
            if (response.status === 401 || response.status === 403) {
                this.logout();
                this.state.message = "登录已失效，请重新填写邀请码";
            } else if (response.ok) {
                const value = (await response.json()) as {
                    label: string;
                    providerReady: boolean;
                    ocrProviders?: unknown;
                };
                if (this.config.session()?.token !== session.token)
                    return this.public();
                this.state = {
                    loggedIn: true,
                    verified: true,
                    label: session.label,
                    providerReady: value.providerReady === true,
                    ocrProviders: advertisedOcrProviders(value.ocrProviders),
                    message: value.providerReady
                        ? "已登录，识别服务可用"
                        : "已登录，统一 API 待配置",
                };
            } else
                this.state = {
                    ...this.state,
                    verified: false,
                    message: "暂时连接不到服务，已保留本机登录状态",
                };
        } catch {
            if (this.config.session()?.token === session.token)
                this.state = {
                    ...this.state,
                    verified: false,
                    message: "暂时连接不到服务，已保留本机登录状态",
                };
        }
        this.changed();
        return this.public();
    }
    async detectWhitespace(
        png: string,
        options: WhiteboardSettings,
        signal: AbortSignal,
    ) {
        const session = this.config.session();
        if (!session) throw new Error("请先使用邀请码登录");
        signal.throwIfAborted();
        const provider = this.config.public?.().ocrProvider;
        const key = createHash("sha256")
            .update(session.token)
            .update(provider || "")
            .update(JSON.stringify(options))
            .update(png)
            .digest("hex");
        for (const [id, entry] of this.whitespaceCache) {
            if (entry.expires <= Date.now()) this.whitespaceCache.delete(id);
        }
        let entry = this.whitespaceCache.get(key);
        if (!entry) {
            while (this.whitespaceCache.size >= 8)
                this.whitespaceCache.delete(
                    this.whitespaceCache.keys().next().value!,
                );
            const result = this.request(`${this.baseUrl}/whitespace`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${session.token}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ png, options, provider }),
                signal: AbortSignal.timeout(12_000),
                redirect: "error",
            }).then(async (response) => {
                if (!response.ok)
                    throw new Error(
                        `空白区域识别暂时不可用（HTTP ${response.status}），将使用中央白板`,
                    );
                const value = (await response.json()) as WhiteboardDetection & {
                    provider?: OcrProvider;
                };
                if (this.config.session()?.token !== session.token)
                    throw new Error("登录状态已变化");
                if (provider && value.provider !== provider)
                    throw new Error("所选识别服务暂时不可用");
                whiteboardRects(value.rects, options.maxRects, 10000, 10000);
                if (value.unprotected)
                    whiteboardRects(value.unprotected, 20, 10000, 10000);
                if (value.protected !== undefined)
                    whiteboardRects(value.protected, 32, 10000, 10000, 0);
                if (value.contentRegions !== undefined)
                    whiteboardRects(value.contentRegions, 64, 10000, 10000, 0);
                if (value.solid !== undefined)
                    whiteboardRects(value.solid, 32, 10000, 10000, 0);
                return value;
            });
            entry = { expires: Date.now() + 60_000, result };
            this.whitespaceCache.set(key, entry);
            void result.catch(() => {
                this.whitespaceCache.delete(key);
            });
        }
        // Leaving a capture cancels its listener, while the bounded request can
        // finish once and serve an immediate return to the same page.
        return new Promise<WhiteboardDetection>((resolve, reject) => {
            const abort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, { once: true });
            entry.result.then(
                (value) => {
                    signal.removeEventListener("abort", abort);
                    if (this.config.session()?.token !== session.token)
                        reject(new Error("登录状态已变化"));
                    else resolve(value);
                },
                (error) => {
                    signal.removeEventListener("abort", abort);
                    reject(error);
                },
            );
        });
    }
    async recognizeFields(
        png: string,
        context: WebQuestionContext,
        signal: AbortSignal,
        fieldBoxes: WebAnswerImageBox[] = [],
        includeCalculation = false,
        observe?: (record: { httpStatus: number; response: unknown }) => void,
        decimalPlaces?: number,
    ): Promise<RecognizedWebAnswer[]> {
        const session = this.config.session();
        if (!session) throw Error("请先使用邀请码登录");
        const send = () =>
            this.request(`${this.baseUrl}/answer-fields`, {
                method: "POST",
                redirect: "error",
                signal,
                headers: {
                    Authorization: `Bearer ${session.token}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    png,
                    context,
                    ...(fieldBoxes.length ? { fieldBoxes } : {}),
                    ...(includeCalculation ? { includeCalculation } : {}),
                    ...(decimalPlaces !== undefined ? { decimalPlaces } : {}),
                    ...(observe ? { includeTrace: true } : {}),
                }),
            });
        const response = await send().catch((error: unknown) => {
            if (
                !(error instanceof TypeError) ||
                signal.aborted ||
                this.config.session()?.token !== session.token
            )
                throw error;
            // Recognition has no webpage side effects. Reuse the same ink and deadline.
            return send();
        });
        const result = await response.json().catch(() => null);
        observe?.({ httpStatus: response.status, response: result });
        if (this.config.session()?.token !== session.token)
            throw Error("登录状态已变化，请重新识别");
        if (response.status === 401 || response.status === 403) {
            this.logout();
            throw Error("登录已失效，请重新填写邀请码");
        }
        if (!response.ok)
            throw Error(
                response.status === 429
                    ? "识别请求过于频繁，请稍后重试"
                    : "未能取得可用的逐框答案，请重新框选或稍后重试",
            );
        if (result?.status === "clarify" && typeof result.message === "string")
            throw Error(result.message.slice(0, 400));
        const remaining = new Map(
            webAnswerFieldTargets(context).map((f) => [f.id, f]),
        );
        if (
            result?.status !== "ready" ||
            !Array.isArray(result.answers) ||
            !remaining.size ||
            result.answers.length !== remaining.size
        )
            throw Error("识别结果未包含所有待填写的答案");
        return result.answers.map((entry: RecognizedWebAnswer) => {
            const field = remaining.get(entry?.id);
            const value = entry?.value;
            if (
                !field ||
                typeof value !== "string" ||
                !value.trim() ||
                value.length > 2048 ||
                ((field.format === "choice" || field.format === "dropdown") &&
                    !field.options?.includes(value))
            )
                throw Error("识别结果与网页控件不匹配");
            remaining.delete(field.id);
            const calculation = entry.calculation;
            const computedValue = entry.computedValue;
            return {
                id: field.id,
                value: value.trim(),
                ...(includeCalculation &&
                field.format !== "choice" &&
                typeof calculation === "string" &&
                calculation.trim() &&
                calculation.length <= 1024
                    ? { calculation }
                    : {}),
                ...(includeCalculation &&
                field.format === "choice" &&
                typeof computedValue === "string" &&
                computedValue.length <= 80 &&
                /^[0-9+./ ±-]+$/.test(computedValue) &&
                /\d/.test(computedValue)
                    ? { computedValue }
                    : {}),
            };
        });
    }
    provider(): FormulaProvider | null {
        if (!this.config.session()) return null;
        const provider = this.config.public?.().ocrProvider;
        return {
            recognize: async (
                png,
                signal,
                outputFormat = "latex",
                mode,
                multipleFormulas,
            ) => {
                const session = this.config.session();
                if (!session) throw new Error("请先使用邀请码登录");
                const sharedFormula =
                    outputFormat === "latex" ||
                    outputFormat === "calculator" ||
                    outputFormat === "inlineMath" ||
                    outputFormat === "markdown";
                const response = await this.request(
                    `${this.baseUrl}/recognize`,
                    {
                        method: "POST",
                        headers: {
                            Authorization: `Bearer ${session.token}`,
                            "Content-Type": "application/json",
                        },
                        body: JSON.stringify({
                            png,
                            outputFormat:
                                outputFormat === "latex"
                                    ? undefined
                                    : outputFormat,
                            provider: sharedFormula ? undefined : provider,
                            formulaMode:
                                mode ?? (sharedFormula ? "shared" : undefined),
                            ...(multipleFormulas ? { multipleFormulas } : {}),
                        }),
                        signal,
                        redirect: "error",
                    },
                );
                if (this.config.session()?.token !== session.token)
                    throw new Error("登录状态已变化，请重新识别");
                if (response.status === 401 || response.status === 403) {
                    this.logout();
                    throw new Error("登录已失效，请重新填写邀请码");
                }
                if (!response.ok)
                    throw new Error(
                        response.status === 503
                            ? "统一 API 尚未配置或暂时不可用，公式图已保存"
                            : response.status === 429
                              ? "识别请求过于频繁，请稍后重试"
                              : response.status === 400
                                ? "未能读取选区或输出格式，请重新框选后重试"
                                : response.status === 504
                                  ? "识别服务超时，可重试"
                                  : "识别服务调用失败，可重试",
                    );
                const value = (await response.json()) as {
                    provider?: OcrProvider;
                    latex: string;
                    formulas?: unknown;
                    prefixLatex?: string;
                    suffixLatex?: string;
                    calculation?: string;
                    model: string;
                    upstreamMs?: unknown;
                    calculatorSupported?: boolean;
                    calculatorParts?: unknown;
                    sourceLatex?: unknown;
                    sourceFormulas?: unknown;
                    detectedType?: import("./formulaProvider").Recognition["detectedType"];
                };
                if (!sharedFormula && provider && value?.provider !== provider)
                    throw new Error("所选识别服务暂时不可用");
                if (this.config.session()?.token !== session.token)
                    throw new Error("登录状态已变化，请重新识别");
                if (
                    !value ||
                    typeof value.latex !== "string" ||
                    typeof value.model !== "string" ||
                    (mode && typeof value.prefixLatex !== "string")
                )
                    throw new Error("识别服务返回无效数据");
                const formulas =
                    multipleFormulas &&
                    Array.isArray(value.formulas) &&
                    value.formulas.length >= 1 &&
                    value.formulas.length <= 12 &&
                    value.formulas.every((entry) => typeof entry === "string")
                        ? value.formulas.map((entry) =>
                              normalizeOutput(entry, outputFormat),
                          )
                        : undefined;
                if (
                    multipleFormulas &&
                    value.formulas !== undefined &&
                    !formulas
                )
                    throw new Error("识别服务返回的公式列表无效");
                const parts = value.calculatorParts;
                const calculatorParts =
                    outputFormat === "calculator" &&
                    value.calculatorSupported === false &&
                    Array.isArray(parts) &&
                    parts.length === formulas?.length &&
                    parts.every(
                        (entry) => entry === null || typeof entry === "string",
                    )
                        ? parts.map((entry) =>
                              entry === null
                                  ? null
                                  : normalizeOutput(entry, "calculator"),
                          )
                        : undefined;
                const source = value.sourceFormulas;
                const sourceFormulas =
                    Array.isArray(source) &&
                    source.length === formulas?.length &&
                    source.every((entry) => typeof entry === "string")
                        ? source.map((entry) => normalizeOutput(entry, "latex"))
                        : typeof value.sourceLatex === "string"
                          ? [normalizeOutput(value.sourceLatex, "latex")]
                          : undefined;
                this.state = {
                    ...this.state,
                    verified: true,
                    providerReady: true,
                    message: "已登录，识别服务可用",
                };
                this.changed();
                return {
                    latex:
                        formulas?.join("\n") ??
                        (mode && !value.latex
                            ? ""
                            : normalizeOutput(
                                  value.latex,
                                  outputFormat,
                                  value.detectedType,
                              )),
                    ...(formulas ? { formulas } : {}),
                    ...(sourceFormulas ? { sourceFormulas } : {}),
                    ...(calculatorParts ? { calculatorParts } : {}),
                    model: value.model,
                    ...(mode ? { prefixLatex: value.prefixLatex } : {}),
                    ...(mode === "completion" &&
                    typeof value.suffixLatex === "string" &&
                    value.suffixLatex.length <= 400
                        ? { suffixLatex: value.suffixLatex }
                        : {}),
                    ...(mode === "completion" &&
                    typeof value.calculation === "string" &&
                    value.calculation.length <= 400
                        ? { calculation: value.calculation }
                        : {}),
                    ...(typeof value.upstreamMs === "number" &&
                    Number.isFinite(value.upstreamMs) &&
                    value.upstreamMs >= 0
                        ? { upstreamMs: value.upstreamMs }
                        : {}),
                    ...(value.calculatorSupported === false
                        ? { calculatorSupported: false }
                        : {}),
                    ...(value.detectedType
                        ? { detectedType: value.detectedType }
                        : {}),
                };
            },
        };
    }
}
