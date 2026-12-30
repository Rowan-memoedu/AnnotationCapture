import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { appendFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import {
    app,
    BrowserWindow,
    clipboard,
    desktopCapturer,
    dialog,
    globalShortcut,
    ipcMain,
    Menu,
    Notification,
    nativeImage,
    screen,
    session,
    shell,
    systemPreferences,
    Tray,
} from "electron";
import minimist from "minimist";
import {
    type CaptureMode,
    type DiagnosticCategory,
    inkCropPadding,
    type OutputFormat,
    type ScreenFrame,
    usesMathAcademyFormat,
    type WebAnswer,
    type WebAnswerLog,
    type WebQuestionContext,
    webAnswerImageBoxes,
    webAnswerModes,
} from "../../lib/annotation";
import { handle } from "../../lib/annotationIpc";
import { mainOn, mainSend } from "../../lib/ipc";
import Store from "../../lib/store/store";
import { whiteboardSettings } from "../../lib/whiteboard";
import { ArchiveStore, decodePng } from "./annotationArchive";
import { AnnotationAuth, serviceUrl } from "./annotationAuth";
import { AnnotationConfig } from "./annotationConfig";
import {
    DiagnosticOutbox,
    diagnosticsPublicKey,
} from "./annotationDiagnostics";
import { ArchiveRetention } from "./annotationRetention";
import { AnnotationStartup } from "./annotationStartup";
import { AnnotationUpdater, acknowledgeUpdate } from "./annotationUpdate";
import { BoardLink } from "./boardLink";
import { captureDefaults } from "./captureDefaults";
import {
    captureMemoryConstrained,
    watchCaptureStartup,
} from "./captureWatchdog";
import { derivationSuffix } from "./derivationCompletion";
import { FormulaJobs, type PreparedFormula } from "./formulaJobs";
import { FormulaTypesetter } from "./formulaTypeset";
import { watchGraspWindow, yieldGraspShortcut } from "./graspShortcut";
import { prepareFrameReader, withFrameFallback } from "./nativeFrames";
import { clipboardDigest, ResultClipboard } from "./resultClipboard";
import { screenshotSource } from "./screenshotSource";
import {
    bindWindowsProfile,
    windowsDataRoot,
    windowsProfileFile,
} from "./updateProfile";
import {
    WebAnswerBridge,
    type WebAnswerCapture,
    type WebAnswerTarget,
} from "./webAnswerBridge";
import {
    positionedWebAnswerField,
    recognizeWebAnswers,
    resolveCaptureResultAnswers,
} from "./webAnswerFormats";
import { warmWhiteboardCalculator } from "./whiteboardCalculator";

app.setName("AnnotationCapture");
const cliArguments = {
    boolean: ["ocr", "quit-for-update", "quitForLocalUpdate"],
    string: ["input"],
};
const args = minimist(process.argv.slice(1), cliArguments);
function requestedUpdateExit(options: Record<string, unknown>) {
    return (
        (process.platform === "win32" || process.platform === "darwin") &&
        (options["quit-for-update"] === true ||
            options.quitForLocalUpdate === true)
    );
}
const instanceRequest = { ocr: args.ocr === true, input: args.input };
const runPath = resolve(__dirname, "../..");
const portableRoot =
    process.env.PORTABLE_EXECUTABLE_DIR || dirname(app.getPath("exe"));
const portableDataRoot = join(portableRoot, "AnnotationCapture-data");
const requestedDataRoot = args.userData || process.env.ANNOTATION_DATA_DIR;
const profileFile =
    app.isPackaged && process.platform === "win32" && !args.testMode
        ? windowsProfileFile(dirname(app.getPath("exe")))
        : undefined;
function resolveDataRoot() {
    try {
        if (profileFile)
            return windowsDataRoot(
                profileFile,
                dirname(app.getPath("exe")),
                requestedDataRoot,
                portableDataRoot,
            );
        return (
            requestedDataRoot ||
            (process.platform === "darwin"
                ? join(app.getPath("appData"), "AnnotationCapture")
                : app.isPackaged
                  ? portableDataRoot
                  : "D:\\AppData\\AnnotationCapture")
        );
    } catch {
        dialog.showErrorBox(
            "无法确认原数据目录",
            "请使用原来的快捷方式启动批注工具，或检查其启动目录与本机安装记录。",
        );
        app.exit(1);
        throw Error("Unable to verify the installed data directory");
    }
}
const dataRoot = resolveDataRoot();
mkdirSync(dataRoot, { recursive: true });
app.setPath("userData", dataRoot);
app.setPath("sessionData", join(dataRoot, "browser"));
const store = new Store({ configPath: join(dataRoot, "config.json") });
let config: AnnotationConfig;
let auth: AnnotationAuth;
let recognitionSession: Electron.Session;
let archive: ArchiveStore;
let diagnostics: DiagnosticOutbox;
let jobs: FormulaJobs;
let pendingFormula:
    | {
          id: string;
          png: string;
          format: OutputFormat;
          reading: PreparedFormula;
      }
    | undefined;
let updater: AnnotationUpdater;
let updateCheckRequested = args["check-updates"] === true;
let updateCheckReady = false;
let retention: ArchiveRetention;
let startup: AnnotationStartup;
let captureWindow: BrowserWindow | null = null;
const webAnswers = new WebAnswerBridge();
let boardLink: BoardLink | undefined;
let webCapture: WebAnswerCapture | undefined;
const captureResults = new Map<
    string,
    Awaited<ReturnType<FormulaJobs["captureResult"]>>
>();
const captureReviewReadings = new Map<string, string[]>();
let webAnswerTarget: WebAnswerTarget | undefined;
let webAnswerReason = "";
let webAnswerBinding: Promise<void> | undefined;
let webAnswerRequest: AbortController | undefined;
let webAnswerAttempt:
    | { target: WebAnswerTarget; log: WebAnswerLog }
    | undefined;
let webAnswerRetry = false;
let backgroundAnswer:
    | { archiveId: string; archived: boolean; filling: boolean }
    | undefined;
let panel: BrowserWindow | null = null;
let tray: Tray | null = null;
let activeCapture = false;
let captureStarting = false;
let captureSaving = false;
let captureReady: Promise<void> | null = null;
let rendererReady: (() => void) | undefined;
let captureLog = Promise.resolve();
function recordCaptureEvent(win: BrowserWindow, reason: string) {
    const memory = process.getSystemMemoryInfo();
    const entry = {
        at: new Date().toISOString(),
        version: app.getVersion(),
        reason,
        ...(captureOpening?.watchdog.snapshot() ?? {
            phase: activeCapture ? "editing" : "prewarm",
        }),
        loading: win.webContents.isLoadingMainFrame(),
        rendererReady: !rendererReady,
        freeMemoryMb: Math.round(memory.free / 1024),
        ...(process.platform === "win32"
            ? { memoryConstrained: captureMemoryConstrained(memory) }
            : {}),
    };
    diagnostics?.event("logs")?.("capture-watchdog", entry);
    const file = join(dataRoot, "capture-events.jsonl");
    captureLog = captureLog
        .then(async () => {
            const size = await stat(file).then(
                (s) => s.size,
                () => 0,
            );
            await appendFile(file, `${JSON.stringify(entry)}\n`, {
                flag: size >= 64 * 1024 ? "w" : "a",
            });
        })
        .catch(() => {});
    return entry;
}
let captureOpening:
    | {
          watchdog: ReturnType<typeof watchCaptureStartup>;
          restorePanel?: BrowserWindow;
          retry?: () => void;
      }
    | undefined;
let captureNotice = "";
let queuedCapture: { input?: string | Buffer; mode: CaptureMode } | undefined;
const frameReaders = new Map<number, ReturnType<typeof prepareFrameReader>>();
const frameHelper = app.isPackaged
    ? join(process.resourcesPath, "ScreenFrame.exe")
    : join(runPath, "out/native/ScreenFrame.exe");
let whitespaceRequest: AbortController | null = null;
let quitting = false;
let shortcutError = "";
const typesetter = new FormulaTypesetter();
const inkRequests = new Map<string, AbortController>();
function cancelInk() {
    for (const controller of inkRequests.values()) controller.abort();
    inkRequests.clear();
}

function cancelPreparedFormula() {
    pendingFormula?.reading.cancel();
    pendingFormula = undefined;
}
const icon = join(runPath, "assets/logo/64x64.png");

function refreshTray() {
    if (!tray) return;
    tray.setToolTip(
        webAnswerRetry
            ? "网页填答未完成，点击返回批注"
            : captureNotice || "AnnotationCapture",
    );
    tray.setContextMenu(
        Menu.buildFromTemplate([
            ...(captureNotice
                ? [
                      { label: captureNotice, enabled: false },
                      { type: "separator" as const },
                  ]
                : []),
            ...(webAnswerRetry
                ? [
                      {
                          label: "查看填答问题并返回批注",
                          click: showCaptureWindow,
                      },
                  ]
                : []),
            { label: "区域截图并批注", click: () => void capture() },
            {
                label: "全屏截图并批注",
                click: () => void capture(undefined, "full"),
            },
            { label: "识别结果与设置", click: showPanel },
            { label: "打开独立白板", click: showWhiteboard },
            {
                label: "区域 OCR（框选后直接识别）",
                click: () => void capture(undefined, "ocr"),
            },
            { type: "separator" },
            ...(startup?.state.supported
                ? [
                      {
                          label: "开机自启动",
                          type: "checkbox" as const,
                          checked: startup.state.enabled,
                          enabled: !startup.state.busy,
                          click: async (item: Electron.MenuItem) => {
                              const state = await startup.setEnabled(
                                  item.checked,
                              );
                              if (state.message)
                                  dialog.showErrorBox(
                                      "开机自启动",
                                      state.message,
                                  );
                          },
                      },
                  ]
                : []),
            { label: "退出", click: quitImmediately },
        ]),
    );
}

function load(win: BrowserWindow, file: string) {
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    return win.loadFile(join(__dirname, "../renderer", file));
}
function changed() {
    panel?.webContents.send("annotation:changed");
}
let whiteboardWindow: BrowserWindow | null = null;

function showWhiteboard() {
    if (whiteboardWindow) {
        whiteboardWindow.focus();
        return;
    }
    const window = new BrowserWindow({
        title: "AnnotationCapture · 白板",
        width: 1050,
        height: 850,
        icon,
        autoHideMenuBar: true,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
        },
    });
    whiteboardWindow = window;
    window.on("closed", () => {
        whiteboardWindow = null;
    });
    void load(window, "whiteboard.html");
}
function showPanel() {
    if (panel && !panel.isDestroyed()) {
        panel.show();
        panel.focus();
        changed();
        return;
    }
    panel = new BrowserWindow({
        title: "AnnotationCapture",
        width: 760,
        height: 810,
        minWidth: 560,
        icon,
        autoHideMenuBar: true,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            sandbox: false,
        },
    });
    panel.on("closed", () => {
        panel = null;
    });
    void load(panel, "annotation.html");
}

function restoreHiddenPanel(window?: BrowserWindow) {
    if (
        window &&
        !window.isDestroyed() &&
        !window.isVisible() &&
        !window.isMinimized()
    )
        window.showInactive();
}

function prepareCaptureWindow() {
    if (captureWindow && !captureWindow.isDestroyed() && captureReady)
        return captureReady;
    const win = new BrowserWindow({
        ...screen.getPrimaryDisplay().bounds,
        icon,
        frame: false,
        transparent: true,
        show: false,
        alwaysOnTop: !args.testMode,
        skipTaskbar: !args.testMode,
        fullscreenable: true,
        resizable: false,
        minimizable: false,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            sandbox: false,
            backgroundThrottling: false,
        },
    });
    captureWindow = win;
    win.on("unresponsive", () => {
        if (win === captureWindow) recordCaptureEvent(win, "unresponsive");
    });
    win.on("responsive", () => {
        if (win === captureWindow) recordCaptureEvent(win, "responsive");
    });
    win.on("close", (event) => {
        if (activeCapture) {
            event.preventDefault();
            mainSend(win.webContents, "annotation_finish", []);
        }
    });
    win.on("closed", () => {
        if (webAnswerRetry) {
            webAnswerRetry = false;
            refreshTray();
        }
        captureResults.clear();
        captureReviewReadings.clear();
        webCapture = undefined;
        webAnswerTarget = undefined;
        webAnswerReason = "";
        webAnswerBinding = undefined;
        webAnswerAttempt = undefined;
        webAnswerRequest?.abort();
        webAnswerRequest = undefined;
        backgroundAnswer = undefined;
        captureOpening?.watchdog.stop();
        captureOpening = undefined;
        captureStarting = false;
        cancelInk();
        cancelPreparedFormula();
        whitespaceRequest?.abort();
        whitespaceRequest = null;
        captureWindow = null;
        captureReady = null;
        rendererReady = undefined;
        activeCapture = false;
        captureSaving = false;
    });
    win.webContents.on("render-process-gone", (_event, details) => {
        if (win !== captureWindow) return;
        if (activeCapture) {
            recordCaptureEvent(win, "renderer-exit");
            failCapture(win, "批注窗口异常退出，本次未归档的笔迹可能丢失。");
        } else if (captureStarting) {
            if (
                details.reason !== "oom" &&
                !captureUnderMemoryPressure() &&
                retryCapture(win)
            )
                return;
            failCapture(
                win,
                "截图画布进程异常退出，可再次按截图快捷键。",
                "renderer-exit",
            );
        } else win.destroy();
    });
    captureReady = new Promise<void>((resolve, reject) => {
        // The renderer signals after installing all its handlers. Ancillary
        // resources can still be loading when the canvas is ready for IPC.
        rendererReady = () => {
            rendererReady = undefined;
            resolve();
        };
        win.once("closed", () => reject(Error("Capture renderer closed")));
        void load(win, "capture.html").catch(reject);
    });
    return captureReady;
}
function frameReader(id: number) {
    const existing = frameReaders.get(id);
    if (existing?.available) return existing;
    const reader = prepareFrameReader(frameHelper);
    frameReaders.set(id, reader);
    return reader;
}
function prewarmCapture() {
    if (
        quitting ||
        (args.testMode && !args.warmCapture) ||
        (!captureWindow &&
            !(args.testMode && args.warmCapture) &&
            captureUnderMemoryPressure())
    )
        return;
    if (process.platform === "win32")
        for (const display of screen.getAllDisplays()) frameReader(display.id);
    const ready = prepareCaptureWindow();
    const win = captureWindow;
    if (!win || !rendererReady) return;
    const retire = (reason: string) => {
        if (win !== captureWindow || captureStarting || activeCapture) return;
        recordCaptureEvent(win, reason);
        win.destroy();
    };
    const timer = setTimeout(() => retire("prewarm-timeout"), 30_000);
    void ready.then(
        () => clearTimeout(timer),
        () => {
            clearTimeout(timer);
            retire("prewarm-error");
        },
    );
}
function captureUnderMemoryPressure() {
    return (
        process.platform === "win32" &&
        captureMemoryConstrained(process.getSystemMemoryInfo())
    );
}
function setCaptureNotice(message: string, notify = false) {
    if (captureNotice !== message) {
        captureNotice = message;
        refreshTray();
        changed();
    }
    if (!notify || args.testMode) return;
    if (process.platform === "win32")
        tray?.displayBalloon({
            title: "AnnotationCapture",
            content: message,
            iconType: "warning",
            noSound: true,
        });
    else if (Notification.isSupported())
        new Notification({
            title: "AnnotationCapture",
            body: message,
            silent: true,
        }).show();
}
function retryCapture(win: BrowserWindow) {
    const retry = captureOpening?.retry;
    if (!retry || win !== captureWindow || activeCapture) return false;
    recordCaptureEvent(win, "retry");
    win.destroy();
    retry();
    return true;
}
function failCapture(
    win: BrowserWindow | undefined,
    message: string,
    reason?: "timeout" | "renderer-exit" | "load-error" | "capture-error",
    restorePanel = captureOpening?.restorePanel,
) {
    if (win && win !== captureWindow) return;
    if (reason && win) {
        const diagnostic = recordCaptureEvent(win, reason);
        void writeFile(
            join(dataRoot, "last-capture-startup-error.json"),
            JSON.stringify(diagnostic),
        ).catch(() => {});
    }
    queuedCapture = undefined;
    captureStarting = false;
    win?.destroy();
    restoreHiddenPanel(restorePanel);
    setCaptureNotice(message, true);
}
async function capture(
    input?: string | Buffer,
    mode: CaptureMode = "region",
    recovery?: {
        point: Electron.Point;
        binding: ReturnType<typeof bindCaptureQuestion>;
        restorePanel?: BrowserWindow;
    },
) {
    if (updater?.installing || quitting) return;
    if (backgroundAnswer && (captureSaving || webAnswerRetry)) {
        queuedCapture = { input, mode };
        advanceQueuedWebAnswer();
        return;
    }
    if (
        captureSaving ||
        (mode === "ocr" && input && (activeCapture || captureStarting))
    ) {
        queuedCapture = { input, mode };
        return;
    }
    if (activeCapture || captureStarting) {
        if (activeCapture) showCaptureWindow();
        return;
    }
    captureStarting = true;
    if (!recovery) setCaptureNotice("");
    const point = recovery?.point ?? screen.getCursorScreenPoint();
    const binding =
        recovery?.binding ?? bindCaptureQuestion(point, !!input, mode);
    const visiblePanel =
        panel?.isVisible() && !panel.isMinimized() ? panel : undefined;
    const restorePanel = visiblePanel ?? recovery?.restorePanel;
    visiblePanel?.hide();
    let win = captureWindow;
    try {
        const ready = prepareCaptureWindow();
        win = captureWindow!;
        const startingWindow = win;
        webAnswerBinding = binding.then((bound) => {
            if (startingWindow !== captureWindow) return;
            webCapture = "target" in bound ? bound.target : undefined;
            webAnswerReason = "message" in bound ? bound.message : "";
        });
        captureOpening = {
            restorePanel,
            retry: recovery
                ? undefined
                : () =>
                      void capture(input, mode, {
                          point,
                          binding,
                          restorePanel,
                      }),
            watchdog: watchCaptureStartup({
                constrained: captureUnderMemoryPressure,
                retryRenderer: !recovery,
                waiting: () => setCaptureNotice("正在准备截图，画布尚未就绪。"),
                expired: (_phase, constrained) => {
                    if (!constrained && retryCapture(startingWindow)) return;
                    failCapture(
                        startingWindow,
                        constrained
                            ? "系统可用内存不足，未能打开批注画布。可再次按截图快捷键。"
                            : "截图等待超时。可再次按截图快捷键。",
                        "timeout",
                    );
                },
            }),
        };
        const display = screen.getDisplayNearestPoint(point);
        await ready;
        if (win !== captureWindow) return;
        captureOpening?.watchdog.advance(input ? "paint" : "frame");
        const bounds = win.getBounds();
        if (
            bounds.x !== display.bounds.x ||
            bounds.y !== display.bounds.y ||
            bounds.width !== display.bounds.width ||
            bounds.height !== display.bounds.height
        )
            win.setBounds(display.bounds);
        mainSend(win.webContents, "clip_init", [
            screen.getAllDisplays(),
            typeof input === "string" ? readFileSync(input) : input,
            display.id,
            undefined,
            mode,
        ]);
    } catch (error) {
        failCapture(
            win ?? undefined,
            String(error),
            "load-error",
            restorePanel,
        );
    }
}

function openOcrCapture(imagePath?: string) {
    try {
        void capture(imagePath ? readFileSync(imagePath) : undefined, "ocr");
    } catch {
        setCaptureNotice("无法读取待识别的图片，请重新打开识别。", true);
    }
}

function bindCaptureQuestion(
    point: Electron.Point,
    hasInput: boolean,
    mode: CaptureMode,
) {
    return hasInput || mode === "ocr"
        ? Promise.resolve({
              message: "请在受支持网站的题目页开始本次批注",
          })
        : webAnswers.capture(point).then(
              (target) => ({ target }),
              (error: Error) => ({ message: error.message }),
          );
}

function finishCapture() {
    const next = queuedCapture;
    queuedCapture = undefined;
    activeCapture = false;
    captureWindow?.destroy();
    if (quitting) app.quit();
    else if (next) void capture(next.input, next.mode);
    else setImmediate(prewarmCapture);
}

function advanceQueuedWebAnswer() {
    if (
        !queuedCapture ||
        !backgroundAnswer?.archived ||
        backgroundAnswer.filling ||
        quitting
    )
        return false;
    void archive.cancelWebAnswer(backgroundAnswer.archiveId).catch((error) => {
        console.error("Failed to record the canceled web answer", error);
    });
    finishCapture();
    return true;
}

async function quitImmediately() {
    await diagnostics?.stop();
    stopGraspWatch?.();
    globalShortcut.unregisterAll();
    tray?.destroy();
    app.exit(0);
}

function updateWorkInProgress() {
    return (
        activeCapture ||
        captureStarting ||
        captureSaving ||
        !!webAnswerRequest ||
        webAnswerRetry ||
        inkRequests.size > 0 ||
        [...(jobs?.jobs.values() ?? [])].some(
            (job) => job.status === "recognizing",
        )
    );
}

type ShortcutEntry = { key: string; mode: CaptureMode };
let registeredShortcuts: ShortcutEntry[] = [];
let stopGraspWatch: (() => void) | undefined;
const isGraspShortcut = (entry: ShortcutEntry) =>
    entry.mode === "full" && /^(alt|option)\+w$/i.test(entry.key);
let routingAnnotation = false;
async function runShortcut(entry: ShortcutEntry) {
    if (isGraspShortcut(entry)) {
        if (routingAnnotation) return;
        routingAnnotation = true;
        try {
            if (await webAnswers.annotatePage()) return;
        } finally {
            routingAnnotation = false;
        }
    }
    void capture(undefined, entry.mode);
}
function registerEntry(entry: ShortcutEntry) {
    if (!entry.key) return;
    const register = () =>
        globalShortcut.register(entry.key, () => {
            void runShortcut(entry);
        });
    const error = `${entry.mode === "full" ? "全屏批注" : entry.mode === "ocr" ? "区域 OCR" : "区域截图"}快捷键 ${entry.key} 已被占用，请更换组合`;
    if (!register()) throw new Error(error);
    if (
        ["win32", "darwin"].includes(process.platform) &&
        isGraspShortcut(entry)
    ) {
        const priority = yieldGraspShortcut(
            () => globalShortcut.unregister(entry.key),
            register,
            (occupied) => {
                const errors = shortcutError
                    .split("；")
                    .filter((item) => item && item !== error);
                if (occupied) errors.push(error);
                shortcutError = errors.join("；");
                changed();
            },
        );
        const helper =
            process.platform === "darwin"
                ? join(dirname(frameHelper), "clipboard-probe")
                : frameHelper;
        const stop = watchGraspWindow(helper, priority.update);
        stopGraspWatch = () => {
            stop();
            priority.dispose();
            stopGraspWatch = undefined;
        };
    }
    registeredShortcuts.push(entry);
}
function setShortcuts(entries: ShortcutEntry[]) {
    stopGraspWatch?.();
    for (const entry of registeredShortcuts)
        globalShortcut.unregister(entry.key);
    registeredShortcuts = [];
    for (const entry of entries) registerEntry(entry);
}
function registerShortcuts(next: {
    shortcut: string;
    fullShortcut: string;
    ocrShortcut?: string;
}) {
    if (
        next.shortcut &&
        next.shortcut.toLowerCase() === next.fullShortcut.toLowerCase()
    )
        throw new Error("两种截图入口不能使用相同快捷键");
    const ocrShortcut = next.ocrShortcut ?? config.public().ocrShortcut;
    const keys = [next.shortcut, next.fullShortcut, ocrShortcut]
        .filter(Boolean)
        .map((key) => key.toLowerCase());
    if (new Set(keys).size !== keys.length)
        throw new Error("截图与 OCR 入口不能使用相同快捷键");
    const previous = [...registeredShortcuts];
    try {
        setShortcuts([
            { key: next.shortcut, mode: "region" },
            { key: next.fullShortcut, mode: "full" },
            { key: ocrShortcut, mode: "ocr" },
        ]);
    } catch (error) {
        setShortcuts(previous);
        throw error;
    }
    return () => setShortcuts(previous);
}

const nativeClipboard =
    !args.testMode &&
    (process.platform === "win32" || process.platform === "darwin");

async function clipboardReadDigest() {
    if (!nativeClipboard) return clipboardDigest(await clipboard.readText());
    const result = await promisify(execFile)(
        process.platform === "win32"
            ? frameHelper
            : join(dirname(frameHelper), "clipboard-probe"),
        ["--clipboard-snapshot"],
        { windowsHide: true, timeout: 900, maxBuffer: 4096 },
    );
    const match = /^\d+ ([\da-f]{64}|-)$/.exec(result.stdout.trim());
    if (!match) throw new Error("无法核实剪贴板内容");
    return match[1];
}

ipcMain.on("store", (event, message) => {
    if (message.type === "get") event.returnValue = store.get(message.path);
    else if (message.type === "getAll") event.returnValue = store.getAll();
    else if (message.type === "path") event.returnValue = store.path();
    else if (message.type === "set") {
        store.set(message.path, message.value);
        event.returnValue = null;
    }
});
mainOn("runPath", () => runPath);
mainOn("userDataPath", () => dataRoot);
mainOn("systemLan", () => "zh-HANS");
mainOn("annotation_capture_ready", (_, event) => {
    if (event.sender === captureWindow?.webContents) rendererReady?.();
});
function showCaptureWindow() {
    if (captureSaving) return;
    const win = captureWindow;
    if (!win || win.isDestroyed()) return;
    if (webAnswerRetry) {
        webAnswerRetry = false;
        refreshTray();
    }
    if (win.isMinimized()) win.restore();
    win.show();
    if (process.platform === "darwin") win.setSimpleFullScreen(true);
    win.setAlwaysOnTop(!args.testMode, "screen-saver");
    win.focus();
    win.webContents.focus();
}
mainOn("clip_show", (_, event) => {
    if (event.sender !== captureWindow?.webContents) return;
    if (captureOpening && !captureOpening.retry)
        recordCaptureEvent(captureWindow, "recovered");
    const restorePanel = captureOpening?.restorePanel;
    captureOpening?.watchdog.stop();
    captureOpening = undefined;
    captureStarting = false;
    activeCapture = true;
    setCaptureNotice("");
    showCaptureWindow();
    restoreHiddenPanel(restorePanel);
});
mainOn("annotation_capture_failed", ([message], event) => {
    if (captureStarting && event.sender === captureWindow?.webContents)
        failCapture(captureWindow, message, "capture-error");
});
mainOn("clip_close", (_, event) => {
    if (event.sender === captureWindow?.webContents) finishCapture();
});
mainOn("clip_hide", () => captureWindow?.hide());
mainOn("windowIgnoreMouse", ([ignore]) =>
    captureWindow?.setIgnoreMouseEvents(ignore),
);
mainOn("getScreens", () => screen.getAllDisplays());
mainOn("dialogMessage", ([options]) => dialog.showMessageBoxSync(options));
mainOn("getMousePos", () => {
    const p = screen.getCursorScreenPoint();
    const b = captureWindow?.getBounds();
    return { ab: p, po: { x: p.x - (b?.x ?? 0), y: p.y - (b?.y ?? 0) } };
});
mainOn("clip_save", async ([ext]) => {
    const r = await dialog.showSaveDialog({
        defaultPath: join(config.public().archiveRoot, `capture.${ext}`),
        filters: [{ name: "Image", extensions: [ext] }],
    });
    captureWindow?.show();
    return r.filePath || "";
});
mainOn("save_file_path", ([ext]) =>
    join(config.public().archiveRoot, `capture-${Date.now()}.${ext}`),
);
mainOn("ok_save", () => {});
handle("captureVisibility", (visible, submissionId) => {
    captureSaving = !visible;
    if (visible) {
        backgroundAnswer = undefined;
        quitting = false;
        queuedCapture = undefined;
        showCaptureWindow();
    } else {
        backgroundAnswer = submissionId
            ? { archiveId: submissionId, archived: false, filling: false }
            : undefined;
        whitespaceRequest?.abort();
        captureWindow?.hide();
    }
});
handle("webAnswerRetryAvailable", () => {
    if (!activeCapture || !captureSaving) return;
    if (backgroundAnswer) backgroundAnswer.filling = false;
    if (advanceQueuedWebAnswer()) return;
    captureSaving = false;
    webAnswerRetry = true;
    refreshTray();
    if (queuedCapture || quitting) {
        queuedCapture = undefined;
        quitting = false;
        showCaptureWindow();
    }
});
handle("detectWhitespace", async (png, tools) => {
    const settings = whiteboardSettings({
        ...config.public().whiteboard,
        ...tools,
    });
    if (!settings.enabled || !activeCapture || captureSaving)
        return { rects: [] };
    const image = nativeImage.createFromBuffer(decodePng(png));
    const size = image.getSize();
    if (image.isEmpty() || size.width > 1600 || size.height > 1600)
        throw new Error("页面预览无效");
    whitespaceRequest?.abort();
    const controller = new AbortController();
    whitespaceRequest = controller;
    const timer = setTimeout(() => controller.abort(), 13_000);
    try {
        return await auth.detectWhitespace(png, settings, controller.signal);
    } finally {
        clearTimeout(timer);
        if (whitespaceRequest === controller) whitespaceRequest = null;
    }
});

async function takeScreenshots() {
    const displays = screen.getAllDisplays();
    const pointer = screen.getCursorScreenPoint();
    function frameInfo(d: Electron.Display) {
        const x = pointer.x - d.bounds.x,
            y = pointer.y - d.bounds.y;
        return {
            id: d.id,
            bounds: d.bounds,
            scaleFactor: d.scaleFactor,
            pointer:
                x >= 0 && y >= 0 && x < d.bounds.width && y < d.bounds.height
                    ? { x: x / d.bounds.width, y: y / d.bounds.height }
                    : undefined,
        };
    }
    async function nativeFrames(signal: AbortSignal) {
        const timeout = constrained ? 3000 : undefined;
        return Promise.all(
            displays.map(async (d) => {
                const rect = screen.dipToScreenRect(null, d.bounds);
                const reader = frameReader(d.id);
                const rgba = await reader
                    .read(rect, timeout, signal)
                    .catch(() => {
                        signal.throwIfAborted();
                        reader.stop();
                        return frameReader(d.id).read(rect, timeout, signal);
                    });
                return {
                    ...frameInfo(d),
                    width: rect.width,
                    height: rect.height,
                    rgba,
                    packed: rgba.length < rect.width * rect.height * 4,
                };
            }),
        );
    }
    const constrained =
        process.platform === "win32" && captureUnderMemoryPressure();
    if (process.platform === "win32")
        return withFrameFallback<ScreenFrame[]>(
            nativeFrames,
            desktopFrames,
            constrained ? 3000 : undefined,
        );
    return desktopFrames();

    async function desktopFrames(signal?: AbortSignal) {
        const width = Math.max(
            ...displays.map((d) => Math.round(d.size.width * d.scaleFactor)),
        );
        const height = Math.max(
            ...displays.map((d) => Math.round(d.size.height * d.scaleFactor)),
        );
        // Request the first frame so macOS can present its system consent dialog.
        const sources = await desktopCapturer
            .getSources({
                types: ["screen"],
                thumbnailSize: { width, height },
            })
            .catch((error) => {
                if (
                    process.platform === "darwin" &&
                    systemPreferences.getMediaAccessStatus("screen") ===
                        "denied"
                )
                    return [];
                throw error;
            });
        if (
            process.platform === "darwin" &&
            systemPreferences.getMediaAccessStatus("screen") === "denied"
        )
            throw Error(
                "请在 macOS 系统设置 → 隐私与安全性 → 屏幕与系统音频录制中允许 AnnotationCapture 录制屏幕，然后重新打开应用。",
            );
        signal?.throwIfAborted();
        return displays.map((d) => {
            const source = screenshotSource(d.id, displays.length, sources);
            if (!source || source.thumbnail.isEmpty())
                throw new Error("无法获取屏幕图像");
            return {
                ...frameInfo(d),
                png: source.thumbnail.toDataURL(),
            };
        });
    }
}
handle("screenshots", async () => {
    const opening = captureOpening;
    const frames = await takeScreenshots();
    if (opening === captureOpening) opening?.watchdog.advance("paint");
    return frames;
});
handle("archiveHistory", () => archive.history());
handle("archivePreview", (entry) => archive.preview(entry));
handle("archive", async (input) => {
    if (nativeImage.createFromBuffer(decodePng(input.png)).isEmpty())
        throw new Error("截图数据无法解码");
    const record = await archive.save(input);
    if (input.webAnswer && backgroundAnswer?.archiveId === record.id) {
        backgroundAnswer.archived = true;
        advanceQueuedWebAnswer();
    }
    return record;
});
handle("formulaPrepare", (png, format) => {
    if (!activeCapture) throw Error("批注已结束，请重新选择");
    decodePng(png);
    cancelPreparedFormula();
    const reading = jobs.prepare(png, format);
    if (!reading) return undefined;
    const id = randomUUID();
    pendingFormula = { id, png, format, reading };
    return id;
});
handle("formulaCancel", (id) => {
    if (pendingFormula?.id === id) cancelPreparedFormula();
});
handle("formula", async (input) => {
    let reading: PreparedFormula | undefined;
    if (input.preparedId) {
        const pending = pendingFormula;
        if (
            !pending ||
            pending.id !== input.preparedId ||
            pending.png !== input.png ||
            pending.format !== input.outputFormat
        )
            throw Error("识别请求已失效，请重新选择");
        reading = pending.reading;
        pendingFormula = undefined;
    }
    try {
        const win = captureWindow;
        await webAnswerBinding;
        const result = await jobs.create(
            input.archiveId,
            input.png,
            input.rect,
            input.outputFormat,
            input.decimalPlaces,
            win === captureWindow && webCapture?.studying === true,
        );
        if (win === captureWindow && result.academyStudy)
            captureResults.set(result.id, null);
        void jobs.run(result.id, input.png, reading);
        return result;
    } catch (error) {
        reading?.cancel();
        throw error;
    }
});
handle("typeset", (latex, font, color) =>
    typesetter.render(latex, font, color),
);
handle("derivationSuffix", derivationSuffix);
handle("inkCancel", (id) => {
    inkRequests.get(id)?.abort();
    inkRequests.delete(id);
});
handle("inkRecognize", async (id, png, mode) => {
    if (
        !/^[a-f0-9-]{36}$/.test(id) ||
        inkRequests.has(id) ||
        inkRequests.size >= 2
    )
        throw new Error("公式识别请求无效或过多");
    if (nativeImage.createFromBuffer(decodePng(png)).isEmpty())
        throw new Error("公式笔迹图无效");
    const provider = auth.provider();
    if (!provider) throw new Error("请先使用邀请码登录");
    const controller = new AbortController();
    inkRequests.set(id, controller);
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
        const result = await provider.recognize(
            png,
            controller.signal,
            "latex",
            mode,
        );
        if (controller.signal.aborted) throw new Error("公式识别已取消");
        return result;
    } finally {
        clearTimeout(timer);
        if (inkRequests.get(id) === controller) inkRequests.delete(id);
    }
});
handle("state", () => ({
    startup: { ...startup.state },
    update: updater.public(),
    archiveCleanup: retention?.public() ?? "",
    diagnostics: diagnostics.public(),
    config: config.public(),
    login: auth.public(),
    jobs: [...jobs.jobs.values()].reverse(),
    shortcutError,
    captureNotice,
}));
ipcMain.handle(
    "annotation:setDiagnosticCategories",
    (event, categories: DiagnosticCategory[]) => {
        if (
            !panel ||
            event.sender !== panel.webContents ||
            event.senderFrame !== panel.webContents.mainFrame
        )
            throw new Error("诊断上传只能在设置面板中更改");
        const saved = config.setDiagnostics(categories);
        diagnostics.preferencesChanged();
        changed();
        return saved;
    },
);
handle("clipboardStatus", () => jobs.clipboardStatus());
handle("captureFormulaResult", async (id) => {
    const result = await jobs.captureResult(id);
    if (!result) return null;
    const job = jobs.get(id);
    const canFill = captureResults.has(id) && !job.recognitionWarning;
    if (canFill) captureResults.set(id, result);
    return {
        ...result,
        canFill,
        academyFormat: usesMathAcademyFormat(job),
        recognitionWarning: job.recognitionWarning,
    };
});
handle("fillCaptureFormulaResult", async (id) => {
    const result = captureResults.get(id);
    if (!result || !activeCapture || !captureSaving)
        throw Error("批注已切换，请重新进入原题");
    const job = jobs.get(id);
    if (job.recognitionWarning) throw Error(job.recognitionWarning);
    if (job.outputIssue) throw Error(job.outputIssue);
    if (job.latex !== result.latex || job.displayParts !== result.displayParts)
        throw Error("识别结果已改变，请重新框选");
    const target = await readWebAnswerTarget();
    if (!target) throw Error(webAnswerReason || "未绑定网页题目");
    const archived = archive.records.get(job.archiveId);
    const display = screen
        .getAllDisplays()
        .find((entry) => entry.id === archived?.screenId);
    const preferredId =
        archived && display
            ? positionedWebAnswerField(target, display, {
                  x: archived.rect.x + job.rect.x - inkCropPadding,
                  y: archived.rect.y + job.rect.y - inkCropPadding,
                  width: job.rect.width + 2 * inkCropPadding,
                  height: job.rect.height + 2 * inkCropPadding,
              })
            : undefined;
    return fillWebAnswers(
        target,
        await resolveCaptureResultAnswers(target, result, {
            preferredId,
            chooseField: chooseWebAnswerField,
        }),
    );
});
handle("copyCaptureFormulaResult", (id, partIndex, editedPart) =>
    jobs.copyCaptureResult(id, partIndex, editedPart),
);
handle("captureConfig", () => config.public());
handle("configureTools", (input) => {
    const result = config.saveTools(input);
    boardLink?.changed();
    if (input.exitAfterRecognition !== undefined)
        captureWindow?.webContents.send(
            "annotation:exitAfterRecognitionChanged",
            result.exitAfterRecognition,
        );
    changed();
    return result;
});
handle("setExitAfterRecognition", (enabled) => {
    const saved = config.setExitAfterRecognition(enabled);
    changed();
    return saved;
});
async function readWebAnswerTarget() {
    const win = captureWindow;
    await webAnswerBinding;
    if (win === captureWindow && webCapture && !webAnswerTarget) {
        const source = webCapture;
        const target = await source.read();
        if (win !== captureWindow || source !== webCapture)
            throw Error("批注已切换，请重新进入原题");
        webAnswerTarget = target;
    }
    return win === captureWindow ? webAnswerTarget : undefined;
}
handle("webAnswerTarget", async () => {
    const target = await readWebAnswerTarget();
    return target
        ? {
              boxes: target.fieldBoxes,
              displays: screen
                  .getAllDisplays()
                  .map(({ id, bounds, scaleFactor }) => ({
                      id,
                      bounds,
                      scaleFactor,
                  })),
          }
        : { reason: webAnswerReason || "未绑定网页题目" };
});
handle("openWebAnswerExtension", async () => {
    const directory = app.isPackaged
        ? join(process.resourcesPath, "math-academy-extension")
        : join(runPath, "browser");
    const error = await shell.openPath(directory);
    if (error) throw Error(error);
});
handle(
    "webAnswerRecognize",
    async ({
        archiveId,
        png,
        plainPng,
        rect,
        screenId,
        mode,
        guideIds,
        decimalPlaces,
    }) => {
        const win = captureWindow;
        await webAnswerBinding;
        const target = webAnswerTarget;
        if (win !== captureWindow || !activeCapture || !target)
            throw Error(webAnswerReason || "请重新进入题目批注");
        if (webAnswerRequest) throw Error("正在填写这道题");
        if (!webAnswerModes.includes(mode)) throw Error("无效的答案转换格式");
        if (
            decimalPlaces !== undefined &&
            (!Number.isInteger(decimalPlaces) ||
                decimalPlaces < 0 ||
                decimalPlaces > 14)
        )
            throw Error("小数位数须为 0 到 14");
        const ink = decodePng(png);
        const image = nativeImage.createFromBuffer(ink);
        const size = image.getSize();
        if (
            image.isEmpty() ||
            rect.width !== size.width ||
            rect.height !== size.height
        )
            throw Error("笔迹图无效");
        const plainInk = plainPng ? decodePng(plainPng) : undefined;
        if (plainInk && !plainInk.subarray(16, 24).equals(ink.subarray(16, 24)))
            throw Error("笔迹图无效");
        const now = new Date().toISOString();
        const log: WebAnswerLog = {
            archiveId,
            mode,
            rect,
            screenId,
            stage: "pending",
            imageSha256: createHash("sha256").update(ink).digest("hex"),
            plainImageSha256: plainInk
                ? createHash("sha256").update(plainInk).digest("hex")
                : undefined,
            startedAt: now,
            updatedAt: now,
            siteId: target.siteId,
            context: target.context,
            ...(mode === "calculatorDecimal"
                ? {
                      decimalPlaces:
                          decimalPlaces ??
                          config.public().calculatorDecimalPlaces,
                  }
                : {}),
        };
        const attempt: NonNullable<typeof webAnswerAttempt> = { target, log };
        webAnswerAttempt = attempt;
        const request = new AbortController();
        webAnswerRequest = request;
        try {
            const display = screen
                .getAllDisplays()
                .find((entry) => entry.id === screenId);
            const guides = display
                ? webAnswerImageBoxes(target.fieldBoxes, display, rect).filter(
                      ([id]) => guideIds === undefined || guideIds.includes(id),
                  )
                : [];
            if (mode !== "latex")
                void warmWhiteboardCalculator().catch(() => {});
            const converted = await recognizeWebAnswers(
                target,
                log,
                request.signal,
                (selection) =>
                    auth.recognizeFields(
                        png,
                        selection.context,
                        AbortSignal.any([
                            request.signal,
                            AbortSignal.timeout(45_000),
                        ]),
                        selection.guides,
                        mode !== "latex",
                        (response) => {
                            log.gateway = response;
                        },
                        log.decimalPlaces,
                    ),
                () =>
                    jobs.readForFill(
                        plainPng ?? png,
                        mode === "latex" &&
                            target.context.fields.every(
                                (field) => field.format === "text",
                            )
                            ? "text"
                            : mode,
                        request.signal,
                        log.decimalPlaces,
                    ),
                {
                    guides,
                    preferredId: display
                        ? positionedWebAnswerField(target, display, rect)
                        : undefined,
                    chooseField: chooseWebAnswerField,
                },
            );
            if (
                request.signal.aborted ||
                target !== webAnswerTarget ||
                !activeCapture
            )
                throw Error("批注已结束，请重新进入原题");
            log.converted = converted;
            return archiveId;
        } catch (error) {
            log.stage = "recognition-failed";
            log.error = error instanceof Error ? error.message : String(error);
            const response = log.gateway?.response as
                | { readings?: unknown }
                | undefined;
            const readings = Array.isArray(response?.readings)
                ? response.readings
                      .filter(
                          (entry): entry is string =>
                              typeof entry === "string" &&
                              entry.length <= 8192 &&
                              !!entry.trim(),
                      )
                      .slice(0, 12)
                : (log.plainRecognition?.displayParts?.map(
                      ({ text }) => text,
                  ) ?? []);
            if (
                readings.length &&
                !request.signal.aborted &&
                target === webAnswerTarget &&
                activeCapture
            ) {
                captureReviewReadings.set(archiveId, readings);
                return { archiveId, readings, warning: log.error };
            }
            throw error;
        } finally {
            if (webAnswerRequest === request) webAnswerRequest = undefined;
        }
    },
);
async function chooseWebAnswerField(
    value: string,
    fields: WebQuestionContext["fields"],
) {
    const { response } = await dialog.showMessageBox({
        type: "question",
        title: "选择待填写的空位",
        message: `识别到 ${value.slice(0, 160)}，请选择对应空位。`,
        buttons: [
            "取消",
            ...fields.map(
                (field, index) =>
                    `第 ${index + 1} 空${field.current ? "（已有答案）" : ""}`,
            ),
        ],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
    });
    return fields[response - 1]?.id;
}
async function fillWebAnswers(
    target: WebAnswerTarget,
    answers: WebAnswer[],
    log?: WebAnswerLog,
) {
    if (!activeCapture || target !== webAnswerTarget)
        throw Error("批注已结束，请重新进入原题");
    let result = await webAnswers.fill(target, answers);
    if ("conflicts" in result) {
        if (log) log.overwriteConflicts = result.conflicts;
        if (!config.public().overwriteWebAnswers) {
            const { response } = await dialog.showMessageBox({
                type: "question",
                title: "覆盖已有答案？",
                message: `本次填写会替换 ${result.conflicts.length} 个答题框里的已有答案。`,
                buttons: ["取消", "确认覆盖"],
                defaultId: 0,
                cancelId: 0,
                noLink: true,
            });
            if (response !== 1) {
                return null;
            }
        }
        if (!activeCapture || target !== webAnswerTarget)
            throw Error("批注已结束，请重新进入原题");
        result = await webAnswers.fill(target, answers, result.conflicts);
        if ("conflicts" in result)
            throw Error("网页已有答案发生了变化，请重新进入批注");
    }
    return result;
}
handle("webAnswerFill", async (id) => {
    const attempt = webAnswerAttempt;
    if (!attempt || attempt.log.archiveId !== id)
        throw Error("批注已结束，请重新进入原题");
    webAnswerAttempt = undefined;
    const { log, target } = attempt;
    log.updatedAt = new Date().toISOString();
    if (log.stage === "recognition-failed") {
        if (backgroundAnswer?.archiveId === id) backgroundAnswer.filling = true;
        await archive.saveWebAnswer(log);
        throw Error(log.error);
    }
    if (backgroundAnswer?.archiveId === id) backgroundAnswer.filling = true;
    log.stage = "filling";
    await archive.saveWebAnswer(log);
    const fillingStarted = performance.now();
    try {
        if (!log.converted) throw Error("批注已结束，请重新进入原题");
        const receipt = await fillWebAnswers(target, log.converted, log);
        if (!receipt) {
            log.stage = "overwrite-canceled";
            return null;
        }
        log.receipt = receipt;
        log.stage = "filled";
    } catch (error) {
        log.stage = "fill-failed";
        log.error = error instanceof Error ? error.message : String(error);
        throw error;
    } finally {
        if (log.elapsedMs)
            log.elapsedMs.filling = performance.now() - fillingStarted;
        log.updatedAt = new Date().toISOString();
        await archive.saveWebAnswer(log);
    }
    return log.receipt;
});
handle("copyWebAnswerReading", async (archiveId, index) => {
    const readings = captureReviewReadings.get(archiveId);
    if (!activeCapture || !readings)
        throw Error("批注已切换，请重新识别");
    if (
        index !== undefined &&
        (!Number.isInteger(index) || index < 0 || index >= readings.length)
    )
        throw Error("无效的识别结果编号");
    await jobs.copyResultText(
        index === undefined ? readings.join("\n") : readings[index],
    );
});
handle("configure", (input) => {
    const rollback = registerShortcuts(input);
    try {
        const previousArchive = config.public().archiveRoot;
        const result = config.save(input);
        boardLink?.changed();
        if (result.archiveRoot !== previousArchive) void startup.ensure();
        if (input.exitAfterRecognition !== undefined)
            captureWindow?.webContents.send(
                "annotation:exitAfterRecognitionChanged",
                result.exitAfterRecognition,
            );
        shortcutError = "";
        changed();
        void retention.run(true);
        return result;
    } catch (error) {
        rollback();
        throw error;
    }
});
handle("copy", (id, text) => jobs.copy(id, text));
handle("retry", (id) => {
    const result = jobs.get(id);
    void jobs.run(id);
    return result;
});
handle("capture", (mode = "region") => {
    if (!["region", "full", "ocr"].includes(mode))
        throw new Error("截图模式无效");
    void capture(undefined, mode);
});
handle("login", async (code) => {
    const result = await auth.login(code);
    void boardLink?.sync();
    return result;
});
handle("connectWebsite", async () => {
    config.requestBoardLink();
    await shell.openExternal(
        "https://memoedu.github.io/GraspMemoEdu-Pages/?whiteboard=connect",
    );
});
handle("logout", () => {
    boardLink?.logout();
    cancelPreparedFormula();
    const state = auth.logout();
    diagnostics.preferencesChanged();
    return state;
});
handle("refreshLogin", () => auth.refresh());
handle("openPanel", () => showPanel());
handle("quit", quitImmediately);
handle("checkUpdates", () => updater.check());
function requestUpdateCheck() {
    if (!updateCheckReady) {
        updateCheckRequested = true;
        return;
    }
    void updater.check().catch(console.error);
}
handle("setAutoUpdate", (enabled) => updater.setEnabled(enabled));
handle("setAutoStart", (enabled) => startup.setEnabled(enabled));
handle("installUpdate", () => updater.install(true));
handle("chooseArchive", async () => {
    const result = await dialog.showOpenDialog({
        properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : result.filePaths[0];
});
handle("openArchive", async () => {
    const path = config.public().archiveRoot;
    mkdirSync(path, { recursive: true });
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
});

if (
    !app.requestSingleInstanceLock(instanceRequest) ||
    requestedUpdateExit(args)
)
    app.quit();
else {
    app.on("second-instance", (_event, argv, _workingDirectory, request) => {
        const incoming = minimist(argv.slice(1), cliArguments);
        if (incoming["check-updates"] === true) {
            requestUpdateCheck();
            return;
        }
        if (requestedUpdateExit(incoming)) {
            const busy =
                updateWorkInProgress() ||
                updater?.installing ||
                BrowserWindow.getAllWindows().some(
                    (win) =>
                        (process.platform === "darwin" || win !== panel) &&
                        win.isVisible(),
                );
            if (!busy) app.quit();
            return;
        }
        if (
            request &&
            typeof request === "object" &&
            "ocr" in request &&
            request.ocr === true
        )
            openOcrCapture(
                "input" in request && typeof request.input === "string"
                    ? request.input
                    : undefined,
            );
        else if (!incoming.background) showPanel();
    });
    app.on("window-all-closed", () => {});
    app.on("before-quit", (event) => {
        if (activeCapture) {
            event.preventDefault();
            quitting = true;
            mainSend(captureWindow?.webContents, "annotation_finish", []);
        } else if (diagnostics?.pendingWrites()) {
            event.preventDefault();
            void diagnostics.stop().then(() => app.quit());
        }
    });
    app.on("will-quit", () => {
        webAnswers.close();
        for (const reader of frameReaders.values()) reader.stop();
        updater?.dispose();
        diagnostics?.stop();
        retention?.dispose();
        stopGraspWatch?.();
        globalShortcut.unregisterAll();
        tray?.destroy();
    });
    app.whenReady().then(() => {
        if (
            (process.platform === "win32" || process.platform === "darwin") &&
            (app.isPackaged || !args.testMode || args.academyTest)
        )
            void webAnswers.start(
                join(
                    dirname(frameHelper),
                    process.platform === "darwin"
                        ? "math-academy-host"
                        : "MathAcademyHost.exe",
                ),
                dataRoot,
                app.isPackaged && !args.testMode,
            );
        config = new AnnotationConfig(
            dataRoot,
            args.archiveRoot || join(dataRoot, "Archive"),
        );
        if (profileFile) bindWindowsProfile(profileFile, dataRoot);
        if (process.platform === "win32")
            app.setAppUserModelId("AnnotationCapture");
        const startupTestName =
            args.testMode &&
            typeof args.startupTestName === "string" &&
            /^AnnotationCapture-Test-[a-zA-Z0-9-]+$/.test(args.startupTestName)
                ? args.startupTestName
                : undefined;
        startup = new AnnotationStartup({
            dataRoot,
            archiveRoot: () => config.public().archiveRoot,
            executable: process.execPath,
            testName: startupTestName,
            worker: app.isPackaged
                ? join(process.resourcesPath, "startup-worker.ps1")
                : join(runPath, "src/main/startup-worker.ps1"),
            disabled:
                (process.platform !== "win32" &&
                    process.platform !== "darwin") ||
                !app.isPackaged ||
                (!!args.testMode && !startupTestName),
            loginItem:
                process.platform === "darwin"
                    ? (enabled) => {
                          if (enabled !== undefined)
                              app.setLoginItemSettings({
                                  openAtLogin: enabled,
                              });
                          return app.getLoginItemSettings().openAtLogin;
                      }
                    : undefined,
            changed: () => {
                refreshTray();
                changed();
            },
        });
        store.setDefaultData(
            captureDefaults(app.getVersion(), config.public().archiveRoot),
        );
        recognitionSession = session.fromPartition("annotation-recognition", {
            cache: false,
        });
        diagnostics = new DiagnosticOutbox({
            directory: join(dataRoot, "DiagnosticsOutbox"),
            version: app.getVersion(),
            publicKey: diagnosticsPublicKey,
            consent: () => config.diagnostics(),
            changed,
            upload: async (id, body, signal) => {
                const login = config.session();
                if (
                    !login ||
                    (args.testMode &&
                        !serviceUrl.startsWith("http://127.0.0.1:"))
                )
                    throw new Error("Diagnostic upload unavailable");
                const response = await recognitionSession.fetch(
                    `${serviceUrl}/diagnostics/${id}`,
                    {
                        method: "POST",
                        redirect: "error",
                        cache: "no-store",
                        signal,
                        headers: {
                            Authorization: `Bearer ${login.token}`,
                            "Content-Type": "application/jose",
                        },
                        body,
                    },
                );
                if (!response.ok)
                    throw new Error(
                        `Diagnostic upload HTTP ${response.status}`,
                    );
                const result = (await response.json()) as { id?: string };
                if (result.id !== id)
                    throw new Error("Diagnostic upload receipt mismatch");
                return id;
            },
        });
        archive = new ArchiveStore(() => config.public().archiveRoot, {
            archive: ({ id, capturedAt, rect, png, annotations }) => {
                const metadata = { archiveId: id, capturedAt, rect };
                if (annotations)
                    diagnostics.event("annotations")?.("capture", {
                        ...metadata,
                        annotations,
                    });
                diagnostics.event("screenshots")?.("capture", {
                    ...metadata,
                    png,
                });
            },
            log: (event, payload) =>
                diagnostics.event("logs")?.(event, payload),
        });
        auth = new AnnotationAuth(config, changed, serviceUrl, (input, init) =>
            diagnostics.recognition(
                (url, options) => recognitionSession.fetch(url, options),
                input,
                init,
            ),
        );
        diagnostics.start();
        if (
            !args.testMode &&
            (process.platform === "win32" || process.platform === "darwin")
        ) {
            boardLink = new BoardLink(
                config,
                webAnswers,
                serviceUrl,
                async () => {
                    await auth.refresh();
                    changed();
                },
                () => showPanel(),
            );
            webAnswers.boardConnected = () => void boardLink?.sync();
            setInterval(() => void boardLink?.sync(), 30_000).unref();
            void boardLink.sync();
        }
        const resultClipboard = new ResultClipboard({
            readDigest: clipboardReadDigest,
            writeText: (text) => clipboard.writeText(text),
        });
        jobs = new FormulaJobs(
            archive,
            () => auth.provider(),
            resultClipboard,
            changed,
            () => config.public().calculatorDecimalPlaces,
        );
        updater = new AnnotationUpdater({
            dataRoot,
            publicMac:
                process.platform === "darwin" &&
                app.isPackaged &&
                JSON.parse(
                    readFileSync(
                        join(app.getAppPath(), "package.json"),
                        "utf8",
                    ),
                ).publicMac === true,
            archiveRoot: () => config.public().archiveRoot,
            worker: app.isPackaged
                ? join(process.resourcesPath, "update-worker.ps1")
                : join(runPath, "src/main/update-worker.ps1"),
            busy: (manual) =>
                updateWorkInProgress() || (!manual && !!panel?.isFocused()),
            changed,
            diagnosticLog: (state) =>
                diagnostics.event("logs")?.("update", state),
            quit: quitImmediately,
            disabled: !!args.testMode,
            testFeed:
                args.testMode && typeof args.updateTestFeed === "string"
                    ? args.updateTestFeed
                    : undefined,
        });
        retention = new ArchiveRetention({
            config: () => ({
                archiveRoot: config.public().archiveRoot,
                archiveRetentionDays: config.public().archiveRetentionDays,
            }),
            busy: () =>
                activeCapture ||
                captureStarting ||
                updater.installing ||
                [...jobs.jobs.values()].some((j) => j.status === "recognizing"),
            trash: (path) => shell.trashItem(path),
            removed: (ids) => {
                archive.forget(ids);
                for (const [id, job] of jobs.jobs) {
                    if (ids.includes(job.archiveId)) jobs.jobs.delete(id);
                }
            },
            changed,
        });
        const shortcuts = config.public();
        const shortcutErrors: string[] = [];
        for (const entry of [
            { key: shortcuts.shortcut, mode: "region" as const },
            { key: shortcuts.fullShortcut, mode: "full" as const },
            { key: shortcuts.ocrShortcut, mode: "ocr" as const },
        ]) {
            try {
                registerEntry(entry);
            } catch (error) {
                shortcutErrors.push(String(error));
            }
        }
        shortcutError = shortcutErrors.join("；");
        tray = new Tray(icon);
        refreshTray();
        tray.on("click", () =>
            webAnswerRetry ? showCaptureWindow() : showPanel(),
        );
        screen.on("display-removed", (_, display) => {
            frameReaders.get(display.id)?.stop();
            frameReaders.delete(display.id);
        });
        if (args.ocr) openOcrCapture(args.input);
        else if (args.input) void capture(args.input, "region");
        else if (args.full) void capture(undefined, "full");
        else if (args.capture) void capture();
        else if (
            !args.updateReceipt &&
            !args.background &&
            args["check-updates"] !== true &&
            !(
                process.platform === "darwin" &&
                app.getLoginItemSettings().wasOpenedAtLogin
            )
        )
            showPanel();
        void acknowledgeUpdate(args.updateReceipt, {
            dataRoot,
            archiveRoot: config.public().archiveRoot,
            loggedIn:
                typeof args.updateReceipt === "string" && !!config.session(),
        })
            .then((ready) => {
                if (!ready) return;
                void startup.ensure();
                updater.start();
                updateCheckReady = true;
                if (updateCheckRequested) requestUpdateCheck();
                retention.start();
                void auth.refresh();
            })
            .catch(() => {});
        setTimeout(prewarmCapture, 0);
    });
}
