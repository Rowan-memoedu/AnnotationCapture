import { button, ele, input, p, textarea, view } from "dkh-ui";
import type {
    AppState,
    FormulaFont,
    FormulaResult,
    OcrProvider,
} from "../../../lib/annotation";
import {
    type OutputFormat,
    outputFormatLabels,
    outputFormats,
} from "../../../lib/annotation";
import { invoke } from "../../../lib/annotationIpc";
import store from "../../../lib/store/renderStore";
import { t } from "../../../lib/translate/translate";
import { initStyle } from "../root/root";
import { annotationStyles } from "./styles";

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
const penColor = input("color")
    .attr({ id: "ac-pen-color", ariaLabel: t("默认画笔颜色") })
    .style({ width: "80px", height: "40px", cursor: "pointer" });
const showMagnifier = input("checkbox").attr({
    id: "ac-show-magnifier",
    ariaLabel: t("批注时显示放大框"),
});
const whiteboardEnabled = input("checkbox").attr({
    id: "ac-whiteboard-enabled",
});
const whiteboardAutoOpen = input("checkbox").attr({
    id: "ac-whiteboard-auto-open",
});
const whiteboardTaskbar = input("checkbox").attr({
    id: "ac-whiteboard-taskbar",
});
const whiteboardChrome = input("checkbox").attr({ id: "ac-whiteboard-chrome" });
const whiteboardLimit = input("number")
    .class("ac-field")
    .attr({
        id: "ac-whiteboard-limit",
        min: "1",
        max: "20",
        step: "1",
        ariaLabel: t("白板矩形数量上限"),
    });
const whiteboardOptions = view("y")
    .class("ac-pressure-settings")
    .attr({ id: "ac-whiteboard-settings" })
    .add([
        ele("h3").add(t("快速白板")),
        ele("label")
            .class("ac-pressure-toggle")
            .add([whiteboardEnabled, t("自动识别页面空白区域")]),
        ele("label")
            .class("ac-pressure-toggle")
            .add([whiteboardAutoOpen, t("全屏批注时自动开启智能白板")]),
        p(
            t(
                "开启后，全屏批注会发送页面预览以识别空白。关闭后仍可使用中央白板和反选白板。",
            ),
        ),
        ele("label")
            .class("ac-pressure-toggle")
            .add([whiteboardTaskbar, t("允许覆盖电脑任务栏")]),
        ele("label")
            .class("ac-pressure-toggle")
            .add([whiteboardChrome, t("允许覆盖窗口顶部信息和窗口按钮")]),
        ele("label")
            .attr({ htmlFor: "ac-whiteboard-limit" })
            .add(t("白板矩形数量上限")),
        whiteboardLimit,
        p(
            t(
                "默认最多 5 块，可设为 1–20。点击白板主按钮可立即创建，选择智能白板会等待识别。",
            ),
        ),
    ]);
function updateWhiteboardSettings() {
    for (const control of [
        whiteboardAutoOpen.el,
        whiteboardTaskbar.el,
        whiteboardChrome.el,
        whiteboardLimit.el,
    ])
        control.disabled = !whiteboardEnabled.el.checked;
}
whiteboardEnabled.on("change", updateWhiteboardSettings);
const penWidth = input("number")
    .class("ac-field")
    .attr({
        id: "ac-pen-width-setting",
        ariaLabel: t("默认画笔粗细"),
        min: "1",
        max: "50",
        step: "1",
    });
const pressureEnabled = input("checkbox").attr({
    id: "ac-pressure-enabled",
    ariaLabel: t("启用笔压"),
});
const scribbleEnabled = input("checkbox").attr({ id: "ac-scribble-enabled" });
const pressureSensitivity = input("number")
    .class("ac-field")
    .attr({
        id: "ac-pressure-sensitivity",
        ariaLabel: t("压感灵敏度"),
        min: "1",
        max: "100",
        step: "1",
    });
const pressureHint = p().class("ac-status").attr({
    id: "ac-pressure-hint",
    role: "status",
    ariaLive: "polite",
});
const pressureSettings = view("y")
    .class("ac-pressure-settings")
    .attr({ id: "ac-pressure-settings" })
    .add([
        ele("label")
            .class("ac-pressure-toggle")
            .add([pressureEnabled, t("启用笔压")]),
        ele("label")
            .attr({ htmlFor: "ac-pressure-sensitivity" })
            .add(t("压感灵敏度")),
        pressureSensitivity,
        pressureHint,
    ]);
function updatePressureSettings() {
    pressureSensitivity.el.disabled = !pressureEnabled.el.checked;
    pressureSensitivity.el.setAttribute(
        "aria-disabled",
        String(!pressureEnabled.el.checked),
    );
    pressureSensitivity.el.setAttribute("aria-invalid", "false");
    pressureSettings.el.dataset.state = "default";
    pressureHint.el.textContent = t(
        "1–100，数值越大，轻重笔画的粗细差越明显。鼠标始终等宽；保存后对下一次批注生效。",
    );
}
pressureEnabled.on("change", updatePressureSettings);
pressureSensitivity.el.setAttribute("aria-describedby", "ac-pressure-hint");
pressureSensitivity.on("input", updatePressureSettings);
const outputFormat = ele("select")
    .class("ac-field")
    .attr({ id: "ac-default-output-format", ariaLabel: t("默认识别输出格式") })
    .add(
        outputFormats.map((format) =>
            ele("option")
                .attr({ value: format })
                .add(t(outputFormatLabels[format])),
        ),
    );
const ocrProvider = ele("select")
    .class("ac-field")
    .attr({ id: "ac-ocr-provider", disabled: true })
    .add([
        ele("option").attr({ value: "openai" }).add("OpenAI"),
        ele("option").attr({ value: "deepseek" }).add("DeepSeek"),
    ]);
const calculatorDecimalPlaces = ele("input").class("ac-field").attr({
    id: "ac-calculator-decimal-places",
    type: "number",
    min: "0",
    max: "14",
    step: "1",
    required: true,
});
const exitAfterRecognition = input("checkbox").attr({
    id: "ac-exit-after-recognition",
});
let savedExitAfterRecognition = false;
const ocrProviderSetting = ele("label")
    .style({ display: "none", flexDirection: "column", gap: "6px" })
    .add([t("识别服务"), ocrProvider]);
const formulaFont = ele("select")
    .class("ac-field")
    .attr({ id: "ac-formula-font", ariaLabel: t("公式字体") })
    .add([
        ele("option").attr({ value: "stix2" }).add("STIX2"),
        ele("option").attr({ value: "newcm" }).add("New Computer Modern"),
    ]);
const lassoRule = ele("select")
    .class("ac-field")
    .attr({ id: "ac-lasso-rule", ariaLabel: t("自由圈选规则") })
    .add([
        ele("option").attr({ value: "intersect" }).add(t("圈到部分笔迹即选中")),
        ele("option").attr({ value: "contain" }).add(t("全部圈住笔迹才选中")),
    ]);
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
    .add([p(t("邀请码")), inviteCode, loginButton]);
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
            p(t("默认画笔颜色")),
            penColor,
            p(t("默认画笔粗细")),
            penWidth,
            pressureSettings,
            ele("label")
                .class("ac-pressure-toggle")
                .add([scribbleEnabled, t("涂抹删除")]),
            p(t("自由圈选规则")),
            lassoRule,
            p(t("同时用于 D 键圈选和按住 D 清除；选中或删除整条笔迹。")),
            p(t("公式字体")),
            formulaFont,
            ele("label")
                .style({ display: "flex", alignItems: "center", gap: "8px" })
                .add([showMagnifier, t("批注时显示放大框")]),
            p(t("默认识别输出格式")),
            outputFormat,
            ele("label")
                .class("ac-pressure-toggle")
                .add([exitAfterRecognition, t("识别后自动退出")]),
            ele("label")
                .attr({ htmlFor: "ac-calculator-decimal-places" })
                .add(t("计算器小数位数")),
            calculatorDecimalPlaces,
            ocrProviderSetting,
            whiteboardOptions,
            action("打开网页填答扩展目录", "ac-web-answer-extension", () =>
                invoke("openWebAnswerExtension"),
            ),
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
                        const sensitivity =
                            pressureSensitivity.el.valueAsNumber;
                        if (
                            !Number.isInteger(sensitivity) ||
                            sensitivity < 1 ||
                            sensitivity > 100
                        ) {
                            pressureSensitivity.el.setAttribute(
                                "aria-invalid",
                                "true",
                            );
                            pressureSettings.el.dataset.state = "error";
                            pressureHint.el.textContent = t(
                                "压感灵敏度须为 1 到 100",
                            );
                            throw new Error(t("压感灵敏度须为 1 到 100"));
                        }
                        pressureSettings.el.dataset.state = "loading";
                        pressureSettings.el.setAttribute("aria-busy", "true");
                        pressureHint.el.textContent = t("正在保存…");
                        try {
                            await invoke("configure", {
                                whiteboard: {
                                    enabled: whiteboardEnabled.el.checked,
                                    autoOpen: whiteboardAutoOpen.el.checked,
                                    maxRects: whiteboardLimit.el.valueAsNumber,
                                    includeTaskbar:
                                        whiteboardTaskbar.el.checked,
                                    includeWindowChrome:
                                        whiteboardChrome.el.checked,
                                },
                                archiveRoot: archivePath.el.value,
                                archiveRetentionDays:
                                    retentionDays.el.valueAsNumber,
                                shortcut: shortcut.el.value,
                                fullShortcut: fullShortcut.el.value,
                                ocrShortcut: ocrShortcut.el.value,
                                penColor: penColor.el.value,
                                penWidth: Number(penWidth.el.value),
                                pressureEnabled: pressureEnabled.el.checked,
                                pressureSensitivity: sensitivity,
                                scribbleEnabled: scribbleEnabled.el.checked,
                                formulaFont: formulaFont.el
                                    .value as FormulaFont,
                                lassoRule: lassoRule.el.value as
                                    | "intersect"
                                    | "contain",
                                showMagnifier: showMagnifier.el.checked,
                                exitAfterRecognition:
                                    exitAfterRecognition.el.checked !==
                                    savedExitAfterRecognition
                                        ? exitAfterRecognition.el.checked
                                        : undefined,
                                outputFormat: outputFormat.el
                                    .value as OutputFormat,
                                calculatorDecimalPlaces:
                                    calculatorDecimalPlaces.el.valueAsNumber,
                                ocrProvider: ocrProvider.el.disabled
                                    ? undefined
                                    : (ocrProvider.el.value as OcrProvider),
                            });
                            await refresh(true);
                            pressureSettings.el.dataset.state = "success";
                            pressureHint.el.textContent = t("设置已保存");
                            notice.el.textContent = t("设置已保存");
                        } catch (error) {
                            pressureSettings.el.dataset.state = "error";
                            pressureHint.el.textContent = String(error);
                            throw error;
                        } finally {
                            pressureSettings.el.setAttribute(
                                "aria-busy",
                                "false",
                            );
                        }
                    }),
                ]),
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
function resultCard(result: FormulaResult) {
    const output = textarea()
        .class("ac-field")
        .attr({
            id: `result-${result.id}`,
            ariaLabel: t("识别结果"),
            rows: 3,
            ariaInvalid: result.outputIssue ? "true" : "false",
        });
    output.el.setAttribute("aria-describedby", `result-status-${result.id}`);
    output.el.value = result.latex;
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
            p(result.message)
                .attr({ id: `result-status-${result.id}`, role: "status" })
                .class(
                    result.status === "error" || result.outputIssue
                        ? "ac-error"
                        : result.status === "copied"
                          ? "ac-success"
                          : "ac-status",
                ),
            result.latex ? output : p(t("识别结果将在这里显示")),
            result.outputFormat === "mathAcademy"
                ? p(
                      t(
                          "点击 Math Academy 网页中的公式输入框，再按 Ctrl+V。粘贴后核对公式；软件不会提交答案。",
                      ),
                  ).class("ac-status")
                : "",
            view("x")
                .style({ gap: "12px", flexWrap: "wrap" })
                .add([
                    action(
                        result.outputFormat === "mathAcademy"
                            ? "复制到 Math Academy"
                            : "复制公式",
                        `copy-${result.id}`,
                        () => invoke("copy", result.id, output.el.value),
                    ).attr({
                        disabled:
                            !result.latex || result.status === "recognizing",
                    }),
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
    if (
        settings ||
        exitAfterRecognition.el.checked === savedExitAfterRecognition
    )
        exitAfterRecognition.el.checked = state.config.exitAfterRecognition;
    savedExitAfterRecognition = state.config.exitAfterRecognition;
    if (settings) {
        whiteboardEnabled.el.checked = state.config.whiteboard.enabled;
        whiteboardAutoOpen.el.checked = state.config.whiteboard.autoOpen;
        whiteboardTaskbar.el.checked = state.config.whiteboard.includeTaskbar;
        whiteboardChrome.el.checked =
            state.config.whiteboard.includeWindowChrome;
        whiteboardLimit.el.value = String(state.config.whiteboard.maxRects);
        updateWhiteboardSettings();
        archivePath.el.value = state.config.archiveRoot;
        retentionDays.el.value = String(state.config.archiveRetentionDays);
        shortcut.el.value = state.config.shortcut;
        fullShortcut.el.value = state.config.fullShortcut;
        ocrShortcut.el.value = state.config.ocrShortcut;
        penColor.el.value = state.config.penColor;
        penWidth.el.value = String(state.config.penWidth);
        pressureEnabled.el.checked = state.config.pressureEnabled;
        pressureSensitivity.el.value = String(state.config.pressureSensitivity);
        scribbleEnabled.el.checked = state.config.scribbleEnabled;
        updatePressureSettings();
        formulaFont.el.value = state.config.formulaFont;
        lassoRule.el.value = state.config.lassoRule;
        showMagnifier.el.checked = state.config.showMagnifier;
        outputFormat.el.value = state.config.outputFormat;
        calculatorDecimalPlaces.el.value = String(
            state.config.calculatorDecimalPlaces,
        );
        summary.el.textContent = `${state.config.fullShortcut || t("点击按钮开始")} ${t("全屏批注")} · ${state.config.shortcut || t("点击按钮开始")} ${t("区域截图")} · ${t("Esc / Ctrl+Enter 归档退出；Ctrl+Shift+Enter 选择公式")}`;
        if (state.shortcutError) notice.el.textContent = state.shortcutError;
    }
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
    const signature = JSON.stringify(state.jobs);
    if (signature !== previousResults) {
        previousResults = signature;
        resultList
            .clear()
            .add(
                state.jobs.length
                    ? state.jobs.map(resultCard)
                    : p(t("完成批注后选择公式，识别结果会在这里显示。")),
            );
    }
}
ipcRenderer.on("annotation:changed", () => {
    void refresh();
});
void refresh(true);
