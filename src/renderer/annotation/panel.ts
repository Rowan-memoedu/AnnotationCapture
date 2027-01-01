import { button, ele, input, p, textarea, view } from "dkh-ui";
import type {
    AppState,
    FormulaResult,
    OcrProvider,
    PublicConfig,
    ToolConfigInput,
} from "../../../lib/annotation";
import {
    formulaTextParts,
    type OutputFormat,
    outputFormatLabels,
    outputFormats,
    usesMathAcademyFormat,
} from "../../../lib/annotation";
import { invoke } from "../../../lib/annotationIpc";
import store from "../../../lib/store/renderStore";
import { t } from "../../../lib/translate/translate";
import { initStyle } from "../root/root";
import { recognitionPreview } from "./recognitionPreview";
import { annotationStyles } from "./styles";
import {
    mergeToolChanges,
    mergeToolOptions,
    toolFields,
    toolSections,
} from "./toolOptions";

const { ipcRenderer } = require("electron") as typeof import("electron");
initStyle(store);
annotationStyles();
document.body.style.overflow = "auto";
const root = view("y")
    .style({
        maxWidth: "760px",
        margin: "auto",
        padding: "28px",
        gap: "24px",
        color: "var(--font-color)",
    })
    .addInto();
const notice = p()
    .class("ac-status")
    .attr({ id: "ac-panel-status", role: "status", ariaLive: "polite" });
const captureStatus = p().class("ac-status");
captureStatus.attr({
    id: "ac-panel-capture-status",
    role: "status",
    ariaLive: "polite",
    hidden: true,
});
const resultList = view("y").style({ gap: "16px" }).attr({ id: "ac-results" });
const archivePath = input()
    .class("ac-field")
    .attr({ id: "ac-archive-root", ariaLabel: t("归档位置") });
const retentionDays = input("number")
    .class("ac-field")
    .attr({
        id: "ac-retention-days",
        ariaLabel: t("存档保留天数"),
        min: "0",
        max: "3650",
        step: "1",
    });
const retentionStatus = p().class("ac-status").attr({
    id: "ac-retention-status",
    role: "status",
    ariaLive: "polite",
});
const shortcut = input()
    .class("ac-field")
    .attr({ id: "ac-shortcut", ariaLabel: t("截图快捷键") });
const fullShortcut = input()
    .class("ac-field")
    .attr({ id: "ac-full-shortcut", ariaLabel: t("全屏批注快捷键") });
const ocrShortcut = input()
    .class("ac-field")
    .attr({ id: "ac-ocr-shortcut", ariaLabel: t("区域 OCR 快捷键") });
const toolDefaults = view("y").class("ac-tool-defaults");
let toolDraft: PublicConfig;
let toolChanges: ToolConfigInput = {};
let toolEditors: ReturnType<typeof toolFields>[] = [];
function showToolDefaults(config: PublicConfig) {
    const withChanges = mergeToolOptions(config, toolChanges);
    toolDraft = withChanges;
    if (toolEditors.length) {
        for (const editor of toolEditors) editor.refresh(toolDraft);
        return;
    }
    toolEditors = Object.entries(toolSections).map(([tool, section]) => {
        const editor = toolFields(tool, toolDraft, "panel", (patch) => {
            toolDraft = mergeToolOptions(toolDraft, patch);
            toolChanges = mergeToolChanges(toolChanges, patch);
            for (const control of toolEditors) control.refresh(toolDraft);
        });
        const panel = ele("fieldset")
            .class("ac-tool-default-group")
            .add(ele("legend").add(t(section.title)));
        panel.el.append(editor.element);
        toolDefaults.add(panel);
        return editor;
    });
}
const ocrProvider = ele("select")
    .class("ac-field")
    .attr({ id: "ac-ocr-provider", disabled: true })
    .add([
        ele("option").attr({ value: "openai" }).add("OpenAI"),
        ele("option").attr({ value: "deepseek" }).add("DeepSeek"),
    ]);
const ocrProviderSetting = ele("label")
    .style({ display: "none", flexDirection: "column", gap: "6px" })
    .add([t("识别服务"), ocrProvider]);
const inviteCode = input("password")
    .class("ac-field")
    .attr({
        id: "ac-invite-code",
        placeholder: "AC-…",
        autocomplete: "off",
        ariaLabel: t("邀请码"),
        ariaRequired: "true",
    });
inviteCode.el.setAttribute("aria-describedby", "ac-login-status");
const loginStatus = p().attr({
    id: "ac-login-status",
    role: "status",
    ariaLive: "polite",
});
const accountLabel = p().attr({ id: "ac-account-label" });
const summary = p().class("ac-status");
const updateStatus = p()
    .attr({ id: "ac-update-status", role: "status", ariaLive: "polite" })
    .class("ac-status");
const automaticUpdates = input("checkbox").attr({
    id: "ac-auto-update",
    ariaLabel: t("每天自动检查并安装更新"),
});
const overwriteWebAnswers = input("checkbox").attr({
    id: "ac-overwrite-web-answers",
});
const diagnosticsStatus = p().class("ac-status").attr({
    id: "ac-diagnostics-status",
    role: "status",
    ariaLive: "polite",
});
async function openRecognitionFeedback() {
    const preview = await invoke("manualFeedbackPreview");
    if (!preview) throw Error(t("暂无可反馈的识别记录，请先进行一次识别。"));
    const dialog = document.createElement("dialog");
    dialog.style.maxWidth = "min(90vw, 600px)";
    const title = document.createElement("h2");
    title.textContent = t("反馈最近一次识别");
    const details = document.createElement("p");
    details.textContent = `${preview.operation} · HTTP ${preview.status} · ${preview.elapsedMs} ms`;
    dialog.append(title, details);
    const image = document.createElement("input");
    image.type = "checkbox";
    if (preview.png) {
        const picture = document.createElement("img");
        picture.src = preview.png;
        picture.style.maxWidth = "100%";
        picture.style.maxHeight = "30vh";
        picture.alt = t("当次识别图片");
        const label = document.createElement("label");
        label.append(image, ` ${t("同时发送上方显示的当次识别图片")}`);
        dialog.append(picture, label);
    } else image.disabled = true;
    const statement = document.createElement("p");
    statement.textContent = t(
        "仅在确认后加密发送所选内容，用于优化识别。题目上下文、模型响应原文与归档截图不会随报告发送。",
    );
    const cancel = document.createElement("button");
    cancel.textContent = t("取消");
    const send = document.createElement("button");
    send.textContent = t("确认发送");
    dialog.append(statement, cancel, send);
    cancel.onclick = () => dialog.close();
    send.onclick = async (event) => {
        if (!event.isTrusted || send.disabled) return;
        send.disabled = cancel.disabled = image.disabled = true;
        try {
            const receipt = await invoke(
                "sendManualFeedback",
                preview.id,
                image.checked,
            );
            diagnosticsStatus.el.textContent = `${t("反馈已提交")} · ${receipt}`;
            dialog.close();
        } catch (error) {
            statement.textContent = String(error);
            send.disabled = cancel.disabled = false;
            image.disabled = !preview.png;
        }
    };
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
}
automaticUpdates.on("change", async () => {
    try {
        await invoke("setAutoUpdate", automaticUpdates.el.checked);
        await refresh();
    } catch (error) {
        notice.el.textContent = String(error);
    }
});
function action(label: string, id: string, fn: () => Promise<unknown>) {
    const b = button(t(label))
        .class("ac-button")
        .attr({ id })
        .on("click", async () => {
            b.el.disabled = true;
            b.el.setAttribute("aria-busy", "true");
            notice.el.classList.remove("ac-error");
            notice.el.textContent = "";
            try {
                await fn();
            } catch (error) {
                notice.el.textContent = String(error);
                notice.class("ac-error");
            } finally {
                b.el.disabled = false;
                b.el.setAttribute("aria-busy", "false");
            }
        });
    return b;
}
const loginButton = action("登录", "ac-login", async () => {
    loginStatus.el.textContent = t("正在登录…");
    loginStatus.el.classList.remove("ac-error");
    inviteCode.el.setAttribute("aria-invalid", "false");
    inviteCode.el.disabled = true;
    try {
        await invoke("login", inviteCode.el.value);
        inviteCode.el.value = "";
        await refresh();
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        loginStatus.el.textContent = message
            .replace(/^Error invoking remote method '[^']+': /, "")
            .replace(/^Error: /, "");
        loginStatus.class("ac-error");
        inviteCode.el.setAttribute("aria-invalid", "true");
    } finally {
        inviteCode.el.disabled = false;
    }
});
inviteCode.on("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        loginButton.el.click();
    }
});
const loginForm = view("y")
    .style({ gap: "12px" })
    .add([
        action("使用 GraspMemoEdu 登录", "ac-website-login", async () => {
            await invoke("connectWebsite");
            loginStatus.el.textContent = t(
                "请在安装了白板扩展的浏览器中登录网站",
            );
        }),
        p(t("邀请码")),
        inviteCode,
        loginButton,
    ]);
const accountActions = view("x")
    .style({ gap: "12px" })
    .add([
        action("重新连接", "ac-refresh-login", async () => {
            await invoke("refreshLogin");
            await refresh();
        }),
        action("退出登录", "ac-logout", async () => {
            await invoke("logout");
            await refresh();
        }),
    ]);
const checkUpdateButton = action(
    "立即检查更新",
    "ac-check-updates",
    async () => {
        await invoke("checkUpdates");
        await refresh();
    },
);
const installUpdateButton = action(
    "安装更新并重启",
    "ac-install-update",
    async () => {
        await invoke("installUpdate");
        await refresh();
    },
);
root.add([
    view("y")
        .style({ gap: "12px" })
        .add([
            ele("h1")
                .style({ fontSize: "26px", fontWeight: "600" })
                .add("AnnotationCapture"),
            summary,
            view("x")
                .style({ gap: "12px" })
                .add([
                    action("退出软件", "ac-quit", () => invoke("quit")),
                    action("打开归档目录", "ac-open-archive", () =>
                        invoke("openArchive"),
                    ),
                ]),
        ]),
    notice,
    captureStatus,
    view()
        .class("ac-card")
        .attr({ id: "ac-login-card" })
        .add([
            ele("h2").add(t("邀请码登录")),
            accountLabel,
            loginStatus,
            loginForm,
            accountActions,
            p(
                t(
                    "本机登录一次后会保留登录状态。登录后使用统一识别服务，无需填写 API。",
                ),
            ),
        ]),
    view("y")
        .style({ gap: "12px" })
        .add([
            ele("h2").add(t("识别结果")),
            p(t("请核对字母大小写和上下标；可修改结果后重新复制。")),
            resultList,
        ]),
    view()
        .class("ac-card")
        .add([
            ele("h2").add(t("设置")),
            p(t("归档位置")),
            archivePath,
            action("选择目录", "ac-choose-directory", async () => {
                const path = await invoke("chooseArchive");
                if (path) archivePath.el.value = path;
            }),
            p(t("存档保留天数")),
            retentionDays,
            p(
                t(
                    "默认保留最近 7 天；0 表示永久保留。启动后及每小时检查，过期存档移至回收站，批注和识别期间延后。",
                ),
            ),
            retentionStatus,
            p(t("区域截图快捷键")),
            shortcut,
            p(t("全屏批注快捷键")),
            fullShortcut,
            p(t("区域 OCR 快捷键")),
            ocrShortcut,
            p(
                t(
                    "区域 OCR 框选后自动判断内容，选区画面会发送给识别服务；不会进入批注。",
                ),
            ),
            ocrProviderSetting,
            ele("h3").add(t("工具默认设置")),
            toolDefaults,
            action("打开网页填答扩展目录", "ac-web-answer-extension", () =>
                invoke("openWebAnswerExtension"),
            ),
            ele("label")
                .style({ display: "flex", alignItems: "center", gap: "8px" })
                .add([overwriteWebAnswers, t("默认覆盖网页已有答案")]),
            p(
                t(
                    "首次使用时，在 Chrome 或 Edge 的扩展管理页加载此目录。在题目页开始批注后，点击「提交」识别全屏笔迹。悬停可改用区域选择或保留小数。",
                ),
            ),
            p(
                t(
                    "公式识别仅发送选区或白板内的批注笔迹。自动空白识别开启时会另行发送页面截图；登录凭据由 Windows 加密保存。",
                ),
            ),
            view("x")
                .style({ gap: "12px", flexWrap: "wrap" })
                .add([
                    action("保存设置", "ac-save-settings", async () => {
                        const invalid =
                            toolDefaults.el.querySelector<HTMLInputElement>(
                                "input:invalid",
                            );
                        if (invalid) {
                            invalid.reportValidity();
                            throw new Error(t("工具设置值无效"));
                        }
                        await invoke("configure", {
                            ...toolChanges,
                            archiveRoot: archivePath.el.value,
                            archiveRetentionDays:
                                retentionDays.el.valueAsNumber,
                            shortcut: shortcut.el.value,
                            fullShortcut: fullShortcut.el.value,
                            ocrShortcut: ocrShortcut.el.value,
                            overwriteWebAnswers: overwriteWebAnswers.el.checked,
                            ocrProvider: ocrProvider.el.disabled
                                ? undefined
                                : (ocrProvider.el.value as OcrProvider),
                        });
                        toolChanges = {};
                        await refresh(true);
                        notice.el.textContent = t("设置已保存");
                    }),
                ]),
        ]),
    view()
        .class("ac-card")
        .add([
            ele("h2").add(t("诊断上传")),
            p(t("识别日志仅在主动确认反馈后加密发送，附件保留 30 天。")),
            action(
                "反馈最近一次识别",
                "ac-manual-feedback",
                openRecognitionFeedback,
            ),
            diagnosticsStatus,
        ]),
    view()
        .class("ac-card")
        .attr({ id: "ac-updates" })
        .add([
            ele("h2").add(t("软件更新")),
            ele("label")
                .style({ display: "flex", alignItems: "center", gap: "8px" })
                .add([automaticUpdates, t("每天自动检查并安装更新")]),
            p(
                t(
                    "批注或识别期间延后安装；更新保留登录、设置和归档。关闭软件时，下次启动补查。",
                ),
            ),
            updateStatus,
            view("x")
                .style({ gap: "12px", flexWrap: "wrap" })
                .add([checkUpdateButton, installUpdateButton]),
        ]),
    p(
        t(
            "基于 eSearch 15.6.1 · GPL-3.0。支持 LaTeX、Markdown 和 Math Academy 公式输出。",
        ),
    ),
]);
let previousResults = "";
let copiedResults: FormulaResult[] = [];
let checkingClipboard = false;

async function refreshClipboardStatus() {
    if (checkingClipboard || !copiedResults.length) return;
    checkingClipboard = true;
    try {
        const receipt = await invoke("clipboardStatus").catch(() => undefined);
        const confirmed = new Set(receipt?.confirmedIds);
        for (const result of copiedResults) {
            const label = document.getElementById(`result-status-${result.id}`);
            if (!label) continue;
            const current = confirmed.has(result.id);
            const message = current
                ? result.message
                : !receipt?.available
                  ? "暂时无法核对剪贴板，可点击复制公式"
                  : "当前剪贴板中没有此结果，可点击复制公式";
            if (label.textContent !== message) label.textContent = message;
            label.classList.toggle("ac-success", current);
            label.classList.toggle("ac-status", !current);
        }
    } finally {
        checkingClipboard = false;
    }
}

function resultCard(result: FormulaResult, font: PublicConfig["formulaFont"]) {
    const academy = usesMathAcademyFormat(result);
    const parts = academy ? formulaTextParts(result) : [result.latex];
    const multiple = parts.length > 1;
    const outputs = parts.map((text, index) => {
        const output = textarea()
            .class("ac-field")
            .attr({
                id: `result-${result.id}${index ? `-${index + 1}` : ""}`,
                ariaLabel: multiple
                    ? `${t("识别结果")} ${index + 1}`
                    : t("识别结果"),
                rows: 3,
                ariaInvalid: result.outputIssue ? "true" : "false",
            });
        output.el.setAttribute(
            "aria-describedby",
            `result-status-${result.id}`,
        );
        output.el.value = text;
        return output;
    });
    const rendered = result.displayParts?.some(({ latex }) => latex)
        ? recognitionPreview(result.displayParts, font)
        : null;
    const fields = multiple ? view().add(outputs) : outputs[0];
    const editor = rendered
        ? ele("details").add([
              ele("summary").attr({
                  id: `edit-result-${result.id}`,
                  textContent: t("编辑"),
              }),
              fields,
          ])
        : fields;
    const preview = ele("img")
        .attr({
            src: `file:///${result.path.replaceAll("\\", "/")}`,
            alt: t("提交识别的选区"),
        })
        .style({
            maxWidth: "100%",
            maxHeight: "200px",
            objectFit: "contain",
            background: "white",
            alignSelf: "flex-start",
        });
    return view()
        .class("ac-card")
        .data({ "job-id": result.id, status: result.status })
        .add([
            preview,
            p(t(outputFormatLabels[result.outputFormat ?? "latex"])),
            p(result.status === "copied" ? "正在核对剪贴板…" : result.message)
                .attr({ id: `result-status-${result.id}`, role: "status" })
                .class(
                    result.status === "error" || result.outputIssue
                        ? "ac-error"
                        : "ac-status",
                ),
            ...(result.latex
                ? [rendered ?? "", editor]
                : [p(t("识别结果将在这里显示"))]),
            academy
                ? p(
                      multiple
                          ? t(
                                "多个答题框可分别复制对应公式，也可在批注结果区使用填入。",
                            )
                          : t(
                                "点击 Math Academy 网页中的公式输入框，再按 Ctrl+V。粘贴后核对公式；软件不会提交答案。",
                            ),
                  ).class("ac-status")
                : "",
            view("x")
                .style({ gap: "12px", flexWrap: "wrap" })
                .add([
                    action(
                        multiple
                            ? "复制全部"
                            : academy
                              ? "复制到 Math Academy"
                              : "复制公式",
                        `copy-${result.id}`,
                        () =>
                            invoke(
                                "copy",
                                result.id,
                                multiple
                                    ? outputs.map((output) => output.el.value)
                                    : outputs[0].el.value,
                            ),
                    ).attr({
                        disabled:
                            !result.latex || result.status === "recognizing",
                    }),
                    ...(multiple
                        ? outputs.map((output, index) =>
                              action(
                                  "复制公式",
                                  `copy-part-${result.id}-${index + 1}`,
                                  async () => {
                                      await invoke(
                                          "copyCaptureFormulaResult",
                                          result.id,
                                          index,
                                          output.el.value,
                                      );
                                      notice.el.textContent =
                                          t("已复制到剪贴板");
                                  },
                              )
                                  .add(` ${index + 1}`)
                                  .attr({
                                      disabled: result.status === "recognizing",
                                  }),
                          )
                        : []),
                    action("重新识别", `retry-${result.id}`, () =>
                        invoke("retry", result.id),
                    ).attr({ disabled: result.status === "recognizing" }),
                ]),
            result.model
                ? p(
                      `${result.model} · ${((result.durationMs ?? 0) / 1000).toFixed(1)} s`,
                  )
                : "",
        ]);
}
async function refresh(settings = false) {
    const state: AppState = await invoke("state");
    captureStatus.el.textContent = state.captureNotice ?? "";
    captureStatus.el.hidden = !state.captureNotice;
    automaticUpdates.el.checked = state.update.enabled;
    updateStatus.el.textContent = `${state.config.version} · ${state.update.message}`;
    updateStatus.el.classList.toggle(
        "ac-error",
        state.update.phase === "error",
    );
    checkUpdateButton.el.disabled = [
        "checking",
        "downloading",
        "installing",
        "ready",
    ].includes(state.update.phase);
    installUpdateButton.el.style.display =
        state.update.phase === "ready" ? "" : "none";
    showToolDefaults(state.config);
    if (settings) {
        archivePath.el.value = state.config.archiveRoot;
        retentionDays.el.value = String(state.config.archiveRetentionDays);
        shortcut.el.value = state.config.shortcut;
        fullShortcut.el.value = state.config.fullShortcut;
        ocrShortcut.el.value = state.config.ocrShortcut;
        overwriteWebAnswers.el.checked = state.config.overwriteWebAnswers;
        summary.el.textContent = `${state.config.fullShortcut || t("点击按钮开始")} ${t("全屏批注")} · ${state.config.shortcut || t("点击按钮开始")} ${t("区域截图")} · ${t("Esc / Ctrl+Enter 归档退出；Ctrl+Shift+Enter 选择公式")}`;
        if (state.shortcutError) notice.el.textContent = state.shortcutError;
    }
    const { pending, lastUploaded, state: diagnosticState } = state.diagnostics;
    const diagnosticMessage =
        diagnosticState === "error"
            ? t("反馈上传未完成，可手动重新提交。")
            : diagnosticState === "uploading"
              ? t("正在上传诊断记录…")
              : lastUploaded
                ? t("最近上传成功")
                : t("仅手动反馈");
    diagnosticsStatus.el.textContent = [
        diagnosticMessage,
        pending || "",
        lastUploaded ?? "",
    ]
        .filter(Boolean)
        .join(" · ");
    diagnosticsStatus.el.classList.toggle(
        "ac-error",
        diagnosticState === "error",
    );
    diagnosticsStatus.el.classList.toggle(
        "ac-success",
        !pending && !!lastUploaded && diagnosticState === "idle",
    );
    const availableProviders = state.login.ocrProviders ?? [];
    const canChooseProvider =
        state.login.verified &&
        (availableProviders.length > 1 ||
            (availableProviders.length === 1 && !!state.config.ocrProvider));
    if (settings || ocrProvider.el.disabled)
        ocrProvider.el.value =
            state.config.ocrProvider ?? availableProviders[0] ?? "openai";
    for (const option of Array.from(ocrProvider.el.options))
        option.disabled = !availableProviders.includes(
            option.value as OcrProvider,
        );
    ocrProvider.el.disabled = !canChooseProvider;
    ocrProviderSetting.el.style.display = canChooseProvider ? "flex" : "none";
    loginStatus.el.textContent = state.login.message;
    retentionStatus.el.textContent = state.archiveCleanup;
    accountLabel.el.textContent = state.login.loggedIn
        ? `${t("已登录：")}${state.login.label}`
        : t("未登录；仍可截图、批注和归档");
    loginForm.el.style.display = state.login.loggedIn ? "none" : "flex";
    accountActions.el.style.display = state.login.loggedIn ? "flex" : "none";
    const signature = JSON.stringify([state.config.formulaFont, state.jobs]);
    if (signature !== previousResults) {
        previousResults = signature;
        copiedResults = state.jobs.filter(
            (result) => result.status === "copied",
        );
        resultList
            .clear()
            .add(
                state.jobs.length
                    ? state.jobs.map((result) =>
                          resultCard(result, state.config.formulaFont),
                      )
                    : p(t("完成批注后选择公式，识别结果会在这里显示。")),
            );
        void refreshClipboardStatus();
    }
}
ipcRenderer.on("annotation:changed", () => {
    void refresh();
});
window.addEventListener("focus", () => void refreshClipboardStatus());
setInterval(() => {
    if (document.visibilityState === "visible" && document.hasFocus())
        void refreshClipboardStatus();
}, 750);
void refresh(true);
