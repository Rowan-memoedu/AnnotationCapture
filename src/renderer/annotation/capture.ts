import { button, type ElType, ele, input, p, view } from "dkh-ui";
import {
    type ArchiveRecord,
    formulaTextParts,
    guideCoversEntry,
    inkBounds,
    inkCropPadding,
    type OutputFormat,
    outputFormatLabels,
    outputFormats,
    type PixelRect,
    type PublicConfig,
    selectedRect,
    type WebAnswerImageBox,
    type WebAnswerMode,
    type WebAnswerSubmission,
    webAnswerImageBoxes,
    webAnswerModes,
} from "../../../lib/annotation";
import { invoke } from "../../../lib/annotationIpc";
import { t } from "../../../lib/translate/translate";
import { installArchiveHistory } from "./archiveHistory";
import { encodeCanvasPng } from "./canvasPng";
import { recognitionPreview } from "./recognitionPreview";
import { annotationStyles } from "./styles";

const { ipcRenderer } = require("electron") as typeof import("electron");

export type CaptureSnapshot = {
    composite: HTMLCanvasElement;
    ink?: HTMLCanvasElement;
    rect: PixelRect;
    inkOrigin?: Pick<PixelRect, "x" | "y">;
    screenId: number;
    annotations?: object;
};

type FormulaSelection = {
    png: string;
    rect: PixelRect;
    outputFormat: OutputFormat;
    imageRect: PixelRect;
    guideIds?: string[];
    plainPng?: string;
    exitAfterRecognition: boolean;
};

function inkPng(
    ink: HTMLCanvasElement,
    rect: PixelRect,
    guides?: (rect: PixelRect) => WebAnswerImageBox[],
) {
    const pixels = ink
        .getContext("2d")!
        .getImageData(rect.x, rect.y, rect.width, rect.height);
    const bounds = inkBounds(pixels.data, pixels.width, pixels.height);
    if (!bounds) return null;
    const source = {
        x: rect.x + bounds.x,
        y: rect.y + bounds.y,
        width: bounds.width,
        height: bounds.height,
    };
    const padding = inkCropPadding;
    const crop = ele("canvas").attr({
        width: source.width + 2 * padding,
        height: source.height + 2 * padding,
    }).el;
    const ctx = crop.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, crop.width, crop.height);
    const imageRect = {
        x: source.x - padding,
        y: source.y - padding,
        width: crop.width,
        height: crop.height,
    };
    const guideIds = [];
    if (guides) {
        const boxes = guides(imageRect);
        ctx.save();
        ctx.globalAlpha = 0.35;
        ctx.strokeStyle = "#245db2";
        ctx.fillStyle = "#245db2";
        ctx.lineWidth = 2;
        ctx.font = "bold 17px sans-serif";
        ctx.textBaseline = "bottom";
        for (const [id, left, top, right, bottom] of boxes) {
            const x = (left * crop.width) / 1000;
            const y = (top * crop.height) / 1000;
            const width = ((right - left) * crop.width) / 1000;
            const height = ((bottom - top) * crop.height) / 1000;
            if (
                !guideCoversEntry(pixels, {
                    x: Math.round(imageRect.x + x - rect.x),
                    y: Math.round(imageRect.y + y - rect.y),
                    width: Math.ceil(width),
                    height: Math.ceil(height),
                })
            )
                continue;
            guideIds.push(id);
            ctx.strokeRect(x, y, width, height);
            const labelY =
                y >= 20 ? y - 1 : Math.min(crop.height, y + height + 17);
            ctx.fillText(id, x, labelY);
        }
        ctx.restore();
    }
    ctx.drawImage(
        ink,
        source.x,
        source.y,
        source.width,
        source.height,
        padding,
        padding,
        source.width,
        source.height,
    );
    const png = crop.toDataURL();
    let plainPng: string | undefined;
    if (guideIds.length) {
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, crop.width, crop.height);
        ctx.drawImage(
            ink,
            source.x,
            source.y,
            source.width,
            source.height,
            padding,
            padding,
            source.width,
            source.height,
        );
        plainPng = crop.toDataURL();
    }
    return { png, imageRect, guideIds, plainPng };
}
export function installCompletion(
    snapshot: (formula: boolean, fullInk?: boolean) => Promise<CaptureSnapshot>,
    rawClose: () => void,
    drawingElement: HTMLElement,
    hasStroke: () => boolean,
    toolConfig: () => PublicConfig | undefined,
    selectTool: (tool: string) => void,
    syncExitDefault: (enabled: boolean, fromDialog?: boolean) => void,
) {
    annotationStyles();
    let capturedAt = new Date().toISOString();
    let busy = false;
    let exitRequested = false;
    let pointerDown: number | undefined;
    let queued: boolean | WebAnswerMode | "region" | null = null;
    let saved:
        | { png: string; metadata: string; record: ArchiveRecord }
        | undefined;
    let selectionOpen = false;
    let fillFromSelection: ((id: string) => void) | undefined;
    const results = ele("aside")
        .attr({
            id: "ac-capture-results",
            ariaLabel: t("识别结果"),
            ariaLive: "polite",
            hidden: true,
        })
        .addInto();
    new ResizeObserver(([entry]) => {
        const width = entry.borderBoxSize[0]?.inlineSize;
        if (width)
            document.documentElement.style.setProperty(
                "--ac-capture-results-width",
                `${width}px`,
            );
    }).observe(results.el);
    async function showResult(id: string) {
        const slot = view().attr({ hidden: true }).addInto(results);
        const result = await invoke("captureFormulaResult", id).catch(
            () => null,
        );
        if (!result?.latex) {
            slot.remove();
            return;
        }
        const { latex: text, displayParts } = result;
        const copyLabel = t("复制");
        const parts = formulaTextParts(result);
        const separate = result.academyFormat && parts.length > 1;
        const copyButton = ele("button")
            .class("ac-button", "ac-capture-result")
            .attr({ type: "button" })
            .add(
                recognitionPreview(
                    displayParts ?? [{ text }],
                    toolConfig()?.formulaFont,
                ),
            )
            .addInto(slot);
        function copyAction(target: HTMLButtonElement, index?: number) {
            const label =
                separate && index === undefined ? t("复制全部") : copyLabel;
            target.title = label;
            return async () => {
                target.disabled = true;
                target.dataset.copy = "";
                target.title = label;
                try {
                    await invoke("copyCaptureFormulaResult", id, index);
                    target.title = t("已复制到剪贴板");
                    target.dataset.copy = "success";
                } catch {
                    target.title = t("复制失败");
                    target.dataset.copy = "error";
                } finally {
                    target.disabled = false;
                }
            };
        }
        copyButton.on("click", copyAction(copyButton.el));
        if (result.canFill) {
            button(t("填入"))
                .class("ac-button", "ac-primary", "ac-fill-result")
                .attr({ type: "button", title: t("填入答题框，不提交答案") })
                .on("click", () => {
                    if (fillFromSelection) fillFromSelection(id);
                    else void finish(false, undefined, id);
                })
                .addInto(slot);
        }
        if (separate) {
            const actions = view()
                .class("ac-result-part-actions")
                .addInto(slot);
            parts.forEach((_, index) => {
                const part = ele("button")
                    .class("ac-button", "ac-copy-result-part")
                    .attr({ type: "button" })
                    .add(`${copyLabel} ${index + 1}`)
                    .addInto(actions);
                part.on("click", copyAction(part.el, index));
            });
        }
        slot.el.hidden = false;
        results.el.hidden = false;
    }
    ipcRenderer.on(
        "annotation:exitAfterRecognitionChanged",
        (_event, enabled: boolean) => {
            syncExitDefault(enabled);
        },
    );
    const status = p()
        .attr({ role: "status", ariaLive: "polite", id: "ac-capture-status" })
        .class("ac-status");
    const history = installArchiveHistory(
        () =>
            !busy &&
            !selectionOpen &&
            !hasStroke() &&
            pointerDown === undefined &&
            document.body.dataset.acReady === "true",
    );
    const toolbar = view()
        .class("ac-toolbar")
        .attr({ id: "ac-completion" })
        .add([
            history.controls,
            status,
            p().attr({ id: "ac-selection-hint", role: "status" }),
            button(t("归档并退出"))
                .class("ac-button")
                .attr({ id: "ac-finish", title: "归档并退出" })
                .on("click", () => {
                    void finish(false);
                }),
            view("x")
                .class("ac-toolbar-group")
                .attr({ id: "ac-formula-actions", hidden: true })
                .add([
                    button(t("选区识别"))
                        .class("ac-button", "ac-primary")
                        .attr({ id: "ac-formula", title: t("选区识别") })
                        .on("click", () => {
                            void finish(true);
                        }),
                ]),
        ])
        .addInto();
    document.addEventListener(
        "pointerdown",
        (event) => {
            if (
                event.isPrimary &&
                event.button === 0 &&
                event.target === drawingElement
            )
                pointerDown ??= event.pointerId;
        },
        true,
    );
    function released() {
        pointerDown = undefined;
        if (queued === null) return;
        const formula = queued;
        queued = null;
        // The canvas commits the final segment in the same pointer event.
        setTimeout(
            () =>
                void (typeof formula === "string"
                    ? submitAnswer(formula)
                    : finish(formula)),
            0,
        );
    }
    function releasePointer(event: PointerEvent) {
        if (event.pointerId === pointerDown && !(event.buttons & 1)) released();
    }
    document.addEventListener("pointerup", releasePointer, true);
    document.addEventListener("pointercancel", releasePointer, true);
    drawingElement.addEventListener("lostpointercapture", releasePointer);
    drawingElement.addEventListener("ac-stroke-end", released);
    window.addEventListener("blur", released);
    document.addEventListener(
        "keydown",
        (event) => {
            if (event.isComposing || selectionOpen) return;
            const target = event.target as HTMLElement | null;
            if (
                (event.key === "ArrowUp" || event.key === "ArrowDown") &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                !event.shiftKey &&
                !target?.isContentEditable &&
                !target?.closest("input, select, textarea")
            ) {
                event.preventDefault();
                event.stopImmediatePropagation();
                void history.navigate(event.key === "ArrowUp" ? 1 : -1);
                return;
            }
            if (history.isOpen() && event.key !== "Escape") {
                event.stopImmediatePropagation();
                return;
            }
            if (
                event.key === "Escape" ||
                (event.key === "Enter" && event.ctrlKey)
            ) {
                event.preventDefault();
                event.stopImmediatePropagation();
                void finish(event.key === "Enter" && event.shiftKey);
            }
        },
        true,
    );

    async function saveSnapshot(
        frozen: CaptureSnapshot,
        png: string,
        submission?: WebAnswerSubmission & { archiveId: string },
    ) {
        const input = {
            capturedAt,
            rect: frozen.rect,
            screenId: frozen.screenId,
            annotations: frozen.annotations,
        };
        const metadata = JSON.stringify(input);
        if (!submission && saved?.png === png && saved.metadata === metadata)
            return saved.record;
        const record = await invoke("archive", {
            ...input,
            png,
            id: submission?.archiveId ?? crypto.randomUUID(),
            ...(submission ? { webAnswer: submission } : {}),
        });
        saved = { png, metadata, record };
        return record;
    }
    async function finish(
        formula: boolean,
        directFormat?: OutputFormat,
        fillId?: string,
    ) {
        if (!formula && !fillId && busy) {
            exitRequested = true;
            return;
        }
        if (busy) return;
        history.close();
        if (pointerDown !== undefined || hasStroke()) {
            if (fillId) {
                status.el.textContent = t("请抬笔后再填入");
                return;
            }
            queued = formula;
            status.el.textContent = t("抬笔后完成归档");
            return;
        }
        busy = true;
        const blocker = view()
            .class("ac-overlay")
            .style({ background: "#101828aa" })
            .add(p(t("正在保存批注…")))
            .attr({ id: "ac-saving", role: "status" })
            .addInto();
        let preparedId: string | undefined;
        try {
            if (!formula || directFormat)
                await invoke("captureVisibility", false);
            const frozen = await snapshot(formula);
            const png = encodeCanvasPng(frozen.composite, true);
            const archived = png.then((image) => saveSnapshot(frozen, image));
            // The archive can fail while the selection dialog is still open.
            let archiveFailed = false;
            void archived.catch(() => {
                archiveFailed = true;
            });
            blocker.remove();
            let selection: FormulaSelection | null = null;
            let keepCapture = false;
            if (formula && !directFormat && frozen.ink) {
                selectTool("recognition");
                selectionOpen = true;
                try {
                    const selected = await selectFormula(
                        frozen.composite,
                        frozen.ink,
                    );
                    if (typeof selected === "string") fillId = selected;
                    else selection = selected;
                } finally {
                    selectionOpen = false;
                }
                if (selection && !archiveFailed) {
                    preparedId = await invoke(
                        "formulaPrepare",
                        selection.png,
                        selection.outputFormat,
                    );
                }
                keepCapture =
                    selection !== null && !selection.exitAfterRecognition;
                if (!keepCapture) await invoke("captureVisibility", false);
            }
            const record = await archived;
            if (fillId) {
                const receipt = await invoke(
                    "fillCaptureFormulaResult",
                    fillId,
                );
                if (!receipt) {
                    status.el.textContent = "";
                    await invoke("captureVisibility", true);
                    return;
                }
            }
            if (directFormat) {
                const rect = {
                    x: 0,
                    y: 0,
                    width: frozen.rect.width,
                    height: frozen.rect.height,
                };
                selection = {
                    png: await png,
                    rect,
                    imageRect: rect,
                    outputFormat: directFormat,
                    exitAfterRecognition: true,
                };
            }
            if (selection) {
                const result = await invoke("formula", {
                    archiveId: record.id,
                    ...selection,
                    preparedId,
                    decimalPlaces: toolConfig()?.calculatorDecimalPlaces,
                });
                if (keepCapture) void showResult(result.id);
            }
            if (keepCapture) {
                status.el.textContent = "";
                return;
            }
            exitRequested = false;
            rawClose();
        } catch (error) {
            exitRequested = false;
            await invoke("captureVisibility", true);
            blocker.remove();
            status.class("ac-error");
            status.el.textContent = `${t("未能完成，画布已保留：")}${captureError(error)}`;
        } finally {
            if (preparedId)
                void invoke("formulaCancel", preparedId).catch(() => {});
            busy = false;
            if (exitRequested) {
                exitRequested = false;
                void finish(false);
            }
        }
    }

    function captureError(error: unknown) {
        return error instanceof Error
            ? error.message.replace(
                  /^Error invoking remote method '[^']+': Error: /,
                  "",
              )
            : String(error);
    }
    async function submitAnswer(input: WebAnswerMode | "region" = "latex") {
        if (busy || history.isOpen()) return;
        if (pointerDown !== undefined || hasStroke()) {
            queued = input;
            return;
        }
        busy = true;
        status.el.classList.remove("ac-error");
        status.el.textContent = t("正在识别最终答案…");
        let hidden = false;
        try {
            const layout = await invoke("webAnswerTarget");
            if (layout.reason) throw Error(layout.reason);
            const frozen = await snapshot(true, input !== "region");
            if (!frozen.ink) throw Error("请先写下最终答案");
            const origin = frozen.inkOrigin ?? frozen.rect;
            const absolute = (rect: PixelRect) => ({
                ...rect,
                x: rect.x + origin.x,
                y: rect.y + origin.y,
            });
            const display = layout.displays?.find(
                (entry) => entry.id === frozen.screenId,
            );
            const guides =
                display && layout.boxes?.length
                    ? (rect: PixelRect) =>
                          webAnswerImageBoxes(
                              layout.boxes,
                              display,
                              absolute(rect),
                          )
                    : undefined;
            let selection: Pick<
                FormulaSelection,
                "png" | "imageRect" | "guideIds" | "plainPng"
            > | null;
            let mode: WebAnswerMode = "latex";
            if (input === "region") {
                selectionOpen = true;
                try {
                    const region = await selectFormula(
                        frozen.composite,
                        frozen.ink,
                        true,
                        guides,
                    );
                    if (!region || typeof region === "string") {
                        status.el.textContent = "";
                        return;
                    }
                    selection = region;
                    mode = region.outputFormat as WebAnswerMode;
                } finally {
                    selectionOpen = false;
                }
            } else {
                const { width, height } = frozen.ink;
                selection = inkPng(
                    frozen.ink,
                    { x: 0, y: 0, width, height },
                    guides,
                );
                mode = input;
            }
            if (!selection) throw Error(t("请先写下最终答案"));
            const { imageRect, png, guideIds, plainPng } = selection;
            const submission = {
                archiveId: crypto.randomUUID(),
                png,
                plainPng,
                rect: absolute(imageRect),
                screenId: frozen.screenId,
                mode,
                guideIds,
                decimalPlaces:
                    mode === "calculatorDecimal"
                        ? toolConfig()?.calculatorDecimalPlaces
                        : undefined,
            };
            await invoke("captureVisibility", false, submission.archiveId);
            hidden = true;
            const [recognized, archived] = await Promise.allSettled([
                invoke("webAnswerRecognize", submission),
                encodeCanvasPng(frozen.composite, true).then((image) =>
                    saveSnapshot(frozen, image, submission),
                ),
            ]);
            if (archived.status === "rejected") throw archived.reason;
            const receipt = await invoke("webAnswerFill", submission.archiveId);
            if (recognized.status === "rejected") throw recognized.reason;
            if (receipt === null) {
                status.el.textContent = "";
                await invoke("captureVisibility", true);
                return;
            }
            exitRequested = false;
            rawClose();
        } catch (error) {
            exitRequested = false;
            status.class("ac-error");
            status.el.textContent = captureError(error);
            if (hidden) await invoke("webAnswerRetryAvailable");
        } finally {
            busy = false;
            if (exitRequested) {
                exitRequested = false;
                void finish(false);
            }
        }
    }
    async function selectFormula(
        composite: HTMLCanvasElement,
        ink: HTMLCanvasElement,
        forSubmit = false,
        guides?: (rect: PixelRect) => WebAnswerImageBox[],
    ) {
        const config = forSubmit ? null : await invoke("captureConfig");
        return new Promise<FormulaSelection | string | null>((resolve) => {
            const outputFormat = ele("select")
                .class("ac-field")
                .attr({ id: "ac-output-format", ariaLabel: t("识别输出格式") })
                .style({ width: "auto", maxWidth: "100%" })
                .add(
                    (forSubmit ? webAnswerModes : outputFormats).map((format) =>
                        ele("option")
                            .attr({ value: format })
                            .add(
                                t(
                                    forSubmit && format === "latex"
                                        ? "普通数学公式"
                                        : forSubmit &&
                                            format === "calculatorCas"
                                          ? "CAS 化简"
                                          : outputFormatLabels[format],
                                ),
                            ),
                    ),
                );
            outputFormat.el.value = config?.outputFormat ?? "latex";
            const formatControls = config
                ? recognitionFormatControls(outputFormat, config.outputFormat)
                : outputFormat;
            const display = ele("canvas")
                .attr({
                    id: "ac-selection",
                    width: composite.width,
                    height: composite.height,
                    ariaLabel: t("拖动框选要识别的批注"),
                })
                .style({
                    maxWidth: "calc(100% - 32px)",
                    maxHeight: "max(120px, calc(100vh - 300px))",
                    width: "auto",
                    height: "auto",
                    cursor: "crosshair",
                    touchAction: "none",
                    background: "white",
                });
            const ctx = display.el.getContext("2d")!;
            let start: { x: number; y: number; pointerId: number } | null =
                null;
            let rect: PixelRect | null = null;
            const instruction = t(
                forSubmit
                    ? "框选手写的最终答案，松开后填写原题"
                    : "拖动框选要识别的批注",
            );
            const info = p(instruction)
                .class("ac-status")
                .attr({ id: "ac-selection-status", role: "status" });
            const exitAfterRecognition = input("checkbox").attr({
                id: "ac-selection-exit-after-recognition",
            });
            exitAfterRecognition.el.setAttribute(
                "aria-describedby",
                "ac-selection-status",
            );
            let savedExitAfterRecognition = config
                ? (toolConfig()?.exitAfterRecognition ??
                  config.exitAfterRecognition)
                : false;
            let saving: Promise<boolean> | undefined;
            function syncExitAfterRecognition(
                _event: unknown,
                enabled: boolean,
            ) {
                savedExitAfterRecognition =
                    toolConfig()?.exitAfterRecognition ?? enabled;
                if (!saving)
                    exitAfterRecognition.el.checked = savedExitAfterRecognition;
            }
            exitAfterRecognition.el.checked = savedExitAfterRecognition;
            exitAfterRecognition.on("change", () => {
                const enabled = exitAfterRecognition.el.checked;
                info.el.textContent = instruction;
                info.el.classList.remove("ac-error");
                exitAfterRecognition.el.setAttribute("aria-busy", "true");
                const request = invoke("setExitAfterRecognition", enabled)
                    .then((saved) => {
                        savedExitAfterRecognition = saved;
                        syncExitDefault(saved, true);
                        return true;
                    })
                    .catch(() => {
                        if (saving === request) {
                            info.el.textContent = t("自动退出设置未保存");
                            info.class("ac-error");
                        }
                        return false;
                    })
                    .finally(() => {
                        if (saving === request) {
                            saving = undefined;
                            exitAfterRecognition.el.checked =
                                savedExitAfterRecognition;
                            exitAfterRecognition.el.removeAttribute(
                                "aria-busy",
                            );
                        }
                    });
                saving = request;
            });
            if (config)
                ipcRenderer.on(
                    "annotation:exitAfterRecognitionChanged",
                    syncExitAfterRecognition,
                );
            const cancel = forSubmit
                ? button(t("返回批注"))
                      .class("ac-button")
                      .attr({ id: "ac-cancel-selection" })
                      .on("click", () => close(null))
                : null;
            const footer =
                cancel ??
                ele("label")
                    .class("ac-pressure-toggle")
                    .add([exitAfterRecognition, t("识别后自动退出")]);
            const overlay = view()
                .class("ac-overlay")
                .attr({
                    role: "dialog",
                    ariaModal: "true",
                    ariaLabel: t("选择公式"),
                    id: "ac-formula-dialog",
                })
                .add([info, formatControls, display, footer])
                .addInto();
            if (!forSubmit) {
                overlay.el.append(results.el);
                fillFromSelection = (id) => close(id);
            }
            function draw() {
                ctx.clearRect(0, 0, display.el.width, display.el.height);
                ctx.drawImage(composite, 0, 0);
                if (rect) {
                    ctx.strokeStyle = "#006cff";
                    ctx.lineWidth = 3;
                    ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
                }
            }
            function point(event: PointerEvent) {
                const b = display.el.getBoundingClientRect();
                return {
                    x: Math.max(
                        0,
                        Math.min(
                            display.el.width,
                            ((event.clientX - b.left) * display.el.width) /
                                b.width,
                        ),
                    ),
                    y: Math.max(
                        0,
                        Math.min(
                            display.el.height,
                            ((event.clientY - b.top) * display.el.height) /
                                b.height,
                        ),
                    ),
                };
            }
            display.on("pointerdown", (event) => {
                if (start || event.button !== 0) return;
                start = { ...point(event), pointerId: event.pointerId };
                rect = null;
                display.el.setPointerCapture(event.pointerId);
                draw();
            });
            display.on("pointermove", (event) => {
                if (start?.pointerId !== event.pointerId) return;
                rect = selectedRect(
                    start,
                    point(event),
                    display.el.width,
                    display.el.height,
                );
                draw();
            });
            display.on("pointerup", (event) => {
                if (start?.pointerId !== event.pointerId) return;
                rect = selectedRect(
                    start,
                    point(event),
                    display.el.width,
                    display.el.height,
                );
                start = null;
                if (rect.width >= 2 && rect.height >= 2) void submit(rect);
                else resetSelection(event);
            });
            function resetSelection(event: PointerEvent) {
                if (start && start.pointerId !== event.pointerId) return;
                start = rect = null;
                draw();
            }
            display.on("lostpointercapture", (event) => {
                if (start) resetSelection(event);
            });
            function key(event: KeyboardEvent) {
                event.stopImmediatePropagation();
                if (event.key === "Escape") {
                    event.preventDefault();
                    close(null);
                }
            }
            function close(selection: FormulaSelection | string | null) {
                fillFromSelection = undefined;
                document.removeEventListener("keydown", key, true);
                ipcRenderer.removeListener(
                    "annotation:exitAfterRecognitionChanged",
                    syncExitAfterRecognition,
                );
                if (!forSubmit) document.body.append(results.el);
                overlay.remove();
                resolve(selection);
            }
            async function submit(rect: PixelRect) {
                while (saving) {
                    if (!(await saving)) return;
                }
                if (!overlay.el.isConnected) return;
                const image = inkPng(ink, rect, guides);
                if (!image) {
                    info.el.textContent = t("选区没有批注笔迹，请重新框选");
                    info.el.classList.remove("ac-error");
                    draw();
                    return;
                }
                close({
                    ...image,
                    rect,
                    outputFormat: outputFormat.el.value as OutputFormat,
                    exitAfterRecognition: exitAfterRecognition.el.checked,
                });
            }
            document.addEventListener("keydown", key, true);
            draw();
            (cancel ?? exitAfterRecognition).el.focus();
        });
    }
    return {
        finish,
        submitAnswer,
        toolbar,
        status,
        start: () => {
            capturedAt = new Date().toISOString();
        },
    };
}

function recognitionFormatControls(
    outputFormat: ElType<HTMLSelectElement>,
    savedFormat: OutputFormat,
) {
    const status = p()
        .class("ac-status")
        .attr({
            id: "ac-output-format-status",
            role: "status",
            ariaLive: "polite",
        })
        .style({ margin: "0" });
    const saveDefault = button(t("保存为默认"))
        .class("ac-button")
        .attr({ id: "ac-save-output-format", disabled: true })
        .style({ flexShrink: "0", minHeight: "44px", whiteSpace: "nowrap" })
        .on("click", async () => {
            if (saveDefault.el.disabled) return;
            const format = outputFormat.el.value as OutputFormat;
            saveDefault.el.disabled = true;
            saveDefault.el.setAttribute("aria-busy", "true");
            status.el.textContent = "";
            status.el.classList.remove("ac-error");
            try {
                const saved = await invoke("configureTools", {
                    outputFormat: format,
                });
                savedFormat = saved.outputFormat;
                status.el.textContent = t("默认设置已保存");
            } catch (error) {
                status.el.textContent = String(error);
                status.el.classList.add("ac-error");
            } finally {
                saveDefault.el.removeAttribute("aria-busy");
                saveDefault.el.disabled = outputFormat.el.value === savedFormat;
            }
        });
    outputFormat.on("change", () => {
        saveDefault.el.disabled =
            saveDefault.el.hasAttribute("aria-busy") ||
            outputFormat.el.value === savedFormat;
        status.el.textContent = "";
        status.el.classList.remove("ac-error");
    });
    outputFormat.style({ minWidth: "0" });
    return view()
        .style({ maxWidth: "100%", alignItems: "center" })
        .add([
            view("x")
                .class("ac-toolbar-group")
                .style({ flexWrap: "nowrap" })
                .add([outputFormat, saveDefault]),
            status,
        ]);
}
