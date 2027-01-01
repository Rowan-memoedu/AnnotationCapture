import type { WhiteboardSettings } from "./whiteboard";
export type PixelRect = { x: number; y: number; width: number; height: number };
export type ScreenFrame = {
    id: number;
    bounds: PixelRect;
    scaleFactor: number;
    pointer?: { x: number; y: number };
} & (
    | { rgba: Uint8Array; width: number; height: number; packed?: boolean }
    | { png: string }
);
export type CaptureMode = "region" | "full" | "ocr";
export type WebQuestionContext = {
    question: string;
    targetIds?: string[];
    fields: {
        id: string;
        format: "latex" | "text" | "choice" | "dropdown";
        current: string;
        options?: string[];
        optionLabels?: string[];
    }[];
};
export function webAnswerFieldTargets(context: WebQuestionContext) {
    const ids = context.targetIds && new Set(context.targetIds);
    return context.fields.filter((field) =>
        ids ? ids.has(field.id) : !field.current,
    );
}
export type WebAnswer = { id: string; value: string };
export type RecognizedWebAnswer = WebAnswer & {
    calculation?: string;
    computedValue?: string;
};
export type ResultClipboardStatus = "copied" | "unavailable";
export type WebAnswerPageReceipt = {
    filled: number;
    readback?: WebAnswer[];
    timings?: { prepareMs: number; writeMs: number; confirmMs: number };
};
export type WebAnswerFieldBox = PixelRect & { id: string };
export type WebAnswerImageBox = [
    id: string,
    left: number,
    top: number,
    right: number,
    bottom: number,
];
export type WebAnswerLayout = {
    reason?: string;
    boxes?: WebAnswerFieldBox[];
    displays?: Pick<ScreenFrame, "id" | "bounds" | "scaleFactor">[];
};

export function webAnswerImageBoxes(
    boxes: WebAnswerFieldBox[] | undefined,
    display: { bounds: PixelRect; scaleFactor: number },
    rect: PixelRect,
): WebAnswerImageBox[] {
    const scale = display.scaleFactor;
    const normalize = (
        point: number,
        displayOrigin: number,
        imageOrigin: number,
        size: number,
    ) =>
        Math.round(
            Math.max(
                0,
                Math.min(
                    1,
                    ((point - displayOrigin) * scale - imageOrigin) / size,
                ),
            ) * 1000,
        );
    return (boxes ?? []).flatMap((box) => {
        const left = normalize(box.x, display.bounds.x, rect.x, rect.width);
        const top = normalize(box.y, display.bounds.y, rect.y, rect.height);
        const right = normalize(
            box.x + box.width,
            display.bounds.x,
            rect.x,
            rect.width,
        );
        const bottom = normalize(
            box.y + box.height,
            display.bounds.y,
            rect.y,
            rect.height,
        );
        return left < right && top < bottom
            ? [[box.id, left, top, right, bottom]]
            : [];
    });
}
export const inkCropPadding = 20;
export const submitTools = {
    submit: ["ai_check", "提交"],
    region: ["rect_select", "区域选择"],
    decimal: ["number", "保留小数"],
    settings: ["setting", "设置"],
} as const;
export const webAnswerModes = [
    "latex",
    "calculatorCas",
    "calculatorDecimal",
] as const;
export type WebAnswerMode = (typeof webAnswerModes)[number];
export type WebAnswerSubmission = {
    png: string;
    plainPng?: string;
    rect: PixelRect;
    screenId: number;
    mode: WebAnswerMode;
    decimalPlaces?: number;
};
export type WebAnswerRecognition = WebAnswerSubmission & {
    archiveId: string;
    guideIds?: string[];
};
export type WebAnswerLog = Omit<WebAnswerSubmission, "png" | "plainPng"> & {
    archiveId: string;
    stage:
        | "pending"
        | "canceled"
        | "recognition-failed"
        | "filling"
        | "overwrite-canceled"
        | "fill-failed"
        | "filled";
    imageSha256: string;
    plainImageSha256?: string;
    startedAt: string;
    updatedAt: string;
    siteId?: string;
    context?: WebQuestionContext;
    targetIds?: string[];
    overwriteConflicts?: string[];
    fieldBoxes?: WebAnswerImageBox[];
    decimalPlaces?: number;
    elapsedMs?: { recognition: number; conversion?: number; filling?: number };
    gateway?: { httpStatus: number; response: unknown };
    recognized?: RecognizedWebAnswer[];
    fieldRecognitionError?: string;
    partialTargetId?: string;
    plainRecognition?: Pick<FormulaResult, "latex" | "displayParts">;
    converted?: WebAnswer[];
    clipboard?: ResultClipboardStatus;
    receipt?: WebAnswerPageReceipt;
    error?: string;
};
export type FormulaFont = "stix2" | "newcm";
export type LassoRule = "intersect" | "contain";
export const outputFormats = [
    "auto",
    "text",
    "markdownText",
    "inlineMath",
    "calculator",
    "calculatorCas",
    "calculatorDecimal",
    "latex",
    "mathAcademy",
    "markdown",
    "mermaid",
] as const;
export type OutputFormat = (typeof outputFormats)[number];
export type InkRecognitionMode = "derivation" | "completion";
export const outputFormatLabels = {
    auto: "自动判断（公式用 $）",
    text: "普通文字",
    markdownText: "Markdown 文字",
    inlineMath: "公式（$…$）",
    calculator: "Calculator",
    calculatorCas: "Calculator（含 CAS）",
    calculatorDecimal: "Calculate（保留小数）",
    latex: "原始 LaTeX",
    mathAcademy: "Math Academy 公式",
    markdown: "Markdown 公式（RemNote / Obsidian）",
    mermaid: "Mermaid 图",
};
export type CaptureInput = {
    id: string;
    capturedAt: string;
    png: string;
    rect: PixelRect;
    screenId: number;
    annotations?: object;
    webAnswer?: WebAnswerSubmission;
};
export type ArchiveRecord = {
    id: string;
    capturedAt: string;
    path: string;
    sha256: string;
    rect: PixelRect;
    screenId: number;
};
export type ArchiveHistoryEntry = Pick<ArchiveRecord, "id" | "capturedAt"> & {
    day: string;
};
export type FormulaState =
    | "unconfigured"
    | "recognizing"
    | "ready"
    | "copied"
    | "review"
    | "error";
export type FormulaDisplayPart = { text: string; latex?: string };
export type FormulaResult = {
    academyStudy?: boolean;
    id: string;
    archiveId: string;
    path: string;
    rect: PixelRect;
    status: FormulaState;
    latex: string;
    displayParts?: FormulaDisplayPart[];
    recognizedLatex?: string;
    attempts?: {
        startedAt: string;
        durationMs: number;
        requestMs?: number;
        upstreamMs?: number;
        status: FormulaState;
        message: string;
        recognizedLatex?: string;
        sourceFormulas?: string[];
        output?: string;
        model?: string;
    }[];
    outputIssue?: string;
    recognitionWarning?: string;
    outputFormat?: OutputFormat;
    decimalPlaces?: number;
    detectedType?: "text" | "markdown" | "mermaid" | "formula";
    message: string;
    model?: string;
    durationMs?: number;
};
export function usesMathAcademyFormat(
    result: Pick<
        FormulaResult,
        "outputFormat" | "academyStudy" | "detectedType"
    >,
) {
    const format = result.outputFormat ?? "latex";
    return (
        format === "mathAcademy" ||
        format === "calculatorCas" ||
        (result.academyStudy === true &&
            ([
                "inlineMath",
                "latex",
                "markdown",
                "calculator",
                "calculatorDecimal",
            ].includes(format) ||
                (format === "auto" && result.detectedType === "formula")))
    );
}

export function formulaTextParts(
    result: Pick<FormulaResult, "latex" | "displayParts">,
) {
    return result.displayParts?.length
        ? result.displayParts.map(({ text }) => text)
        : [result.latex];
}

export const ocrProviders = ["openai", "deepseek"] as const;
export type OcrProvider = (typeof ocrProviders)[number];
export type DrawingStyle = {
    color?: string;
    fill?: string;
    width?: number;
    shadow?: number;
};
export type DrawingStyles = Record<string, DrawingStyle>;
export const diagnosticCategories = [
    "annotations",
    "screenshots",
    "recognition",
    "logs",
] as const;
export type DiagnosticCategory = (typeof diagnosticCategories)[number];
export type DiagnosticConsent = Partial<Record<DiagnosticCategory, string>>;
export type DiagnosticStatus = {
    pending: number;
    state: "idle" | "uploading" | "paused" | "error";
    lastUploaded?: string;
};
export type ManualDiagnosticPreview = {
    id: string;
    operation: string;
    png?: string;
    status: number;
    outcome: "ready" | "error";
    elapsedMs: number;
};
export type PublicConfig = {
    whiteboard: WhiteboardSettings;
    archiveRoot: string;
    shortcut: string;
    fullShortcut: string;
    ocrShortcut: string;
    penColor: string;
    penWidth: number;
    pressureEnabled: boolean;
    pressureSensitivity: number;
    scribbleEnabled: boolean;
    holdShapeEnabled: boolean;
    drawingStyles: DrawingStyles;
    filterValues: import("./annotationToolFilters").AnnotationFilterValues;
    showMagnifier: boolean;
    exitAfterRecognition: boolean;
    overwriteWebAnswers: boolean;
    outputFormat: OutputFormat;
    calculatorDecimalPlaces: number;
    ocrProvider?: OcrProvider;
    formulaFont: FormulaFont;
    lassoRule: LassoRule;
    archiveRetentionDays: number;
    diagnosticCategories: DiagnosticCategory[];
    version: string;
};
export type LoginSession = { token: string; accountId: string; label: string };
export type LoginState = {
    loggedIn: boolean;
    verified: boolean;
    label: string;
    providerReady: boolean;
    ocrProviders?: OcrProvider[];
    message: string;
};
export type ConfigInput = {
    whiteboard?: Partial<WhiteboardSettings>;
    archiveRoot: string;
    shortcut: string;
    fullShortcut: string;
    ocrShortcut?: string;
    penColor?: string;
    penWidth?: number;
    pressureEnabled?: boolean;
    pressureSensitivity?: number;
    scribbleEnabled?: boolean;
    holdShapeEnabled?: boolean;
    drawingStyles?: DrawingStyles;
    filterValues?: import("./annotationToolFilters").AnnotationFilterValues;
    showMagnifier?: boolean;
    exitAfterRecognition?: boolean;
    overwriteWebAnswers?: boolean;
    outputFormat?: OutputFormat;
    calculatorDecimalPlaces?: number;
    ocrProvider?: OcrProvider;
    formulaFont?: FormulaFont;
    lassoRule?: LassoRule;
    archiveRetentionDays?: number;
};
export type ToolConfigInput = Omit<
    ConfigInput,
    | "archiveRoot"
    | "archiveRetentionDays"
    | "shortcut"
    | "fullShortcut"
    | "ocrShortcut"
    | "ocrProvider"
>;
export type AppState = {
    startup: StartupState;
    update: UpdateState;
    archiveCleanup: string;
    diagnostics: DiagnosticStatus;
    config: PublicConfig;
    login: LoginState;
    jobs: FormulaResult[];
    shortcutError: string;
    captureNotice?: string;
};
export type StartupState = {
    supported: boolean;
    enabled: boolean;
    busy: boolean;
    method: "task" | "run" | "loginItem" | "unavailable";
    message: string;
};
export type UpdateState = {
    enabled: boolean;
    phase:
        | "idle"
        | "checking"
        | "current"
        | "downloading"
        | "ready"
        | "installing"
        | "error";
    message: string;
    lastCheckedAt?: string;
    version?: string;
};

export function selectedRect(
    a: { x: number; y: number },
    b: { x: number; y: number },
    width: number,
    height: number,
): PixelRect {
    const x = Math.max(0, Math.floor(Math.min(a.x, b.x)));
    const y = Math.max(0, Math.floor(Math.min(a.y, b.y)));
    const right = Math.min(width, Math.ceil(Math.max(a.x, b.x)));
    const bottom = Math.min(height, Math.ceil(Math.max(a.y, b.y)));
    return {
        x,
        y,
        width: Math.max(0, right - x),
        height: Math.max(0, bottom - y),
    };
}

export function inkBounds(
    pixels: Uint8ClampedArray,
    width: number,
    height: number,
): PixelRect | null {
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < height; y++) {
        const row = y * width * 4 + 3;
        let first = 0;
        while (first < width && pixels[row + first * 4] <= 8) first++;
        if (first === width) continue;
        let last = width - 1;
        while (last > first && pixels[row + last * 4] <= 8) last--;
        left = Math.min(left, first);
        right = Math.max(right, last);
        top = Math.min(top, y);
        bottom = y;
    }
    if (right < left) return null;
    return {
        x: left,
        y: top,
        width: right - left + 1,
        height: bottom - top + 1,
    };
}

export function guideCoversEntry(
    ink: { data: Uint8ClampedArray; width: number; height: number },
    field: PixelRect,
): boolean {
    const { x, y, width, height } = field;
    const right = x + width;
    const bottom = y + height;
    const gap = Math.max(4, Math.ceil(height * 0.4));
    const overlap = Math.max(8, Math.ceil(height * 0.25));
    const start = Math.max(0, x - gap - overlap);
    const end = Math.min(ink.width, right + gap + overlap);
    const scanTop = Math.max(0, y - gap);
    const scanBottom = Math.min(ink.height, bottom + gap);
    let first = -1;
    let last = -1;
    let inside = false;
    let touchesField = false;
    for (let column = start; column < end; column++) {
        let present = false;
        let insideColumn = false;
        for (let row = scanTop; row < scanBottom; row++) {
            if (ink.data[(row * ink.width + column) * 4 + 3] <= 8) continue;
            present = true;
            if (column >= x && column < right && row >= y && row < bottom)
                insideColumn = true;
        }
        if (!present) continue;
        if (last < 0 || column - last > gap) {
            first = column;
            touchesField = false;
        }
        touchesField ||= insideColumn;
        inside ||= insideColumn;
        last = column;
        if (touchesField && first <= x - overlap && last >= right + overlap)
            return false;
    }
    return inside;
}

export type AnnotationMessages = {
    webAnswerTarget: () => WebAnswerLayout;
    webAnswerRecognize: (
        input: WebAnswerRecognition,
    ) => string | { archiveId: string; readings: string[]; warning: string };
    webAnswerFill: (recognitionId: string) => WebAnswerPageReceipt | null;
    copyWebAnswerReading: (archiveId: string, index?: number) => void;
    webAnswerRetryAvailable: () => void;
    openWebAnswerExtension: () => void;
    setAutoStart: (enabled: boolean) => StartupState;
    detectWhitespace: (
        png: string,
        settings?: WhiteboardSettings,
    ) => import("./whiteboard").WhiteboardDetection;
    captureVisibility: (visible: boolean, submissionId?: string) => void;
    captureConfig: () => PublicConfig;
    setExitAfterRecognition: (enabled: boolean) => boolean;
    checkUpdates: () => UpdateState;
    installUpdate: () => UpdateState;
    setAutoUpdate: (enabled: boolean) => UpdateState;
    inkRecognize: (
        id: string,
        png: string,
        mode?: InkRecognitionMode,
    ) => {
        latex: string;
        model: string;
        prefixLatex?: string;
        suffixLatex?: string;
        calculation?: string;
    };
    derivationSuffix: (
        previous: string,
        prefix: string,
        calculation?: string,
    ) => string | null;
    inkCancel: (id: string) => void;
    typeset: (latex: string, font: FormulaFont, color: string) => string;
    screenshots: () => ScreenFrame[];
    archive: (input: CaptureInput) => ArchiveRecord;
    archiveHistory: () => ArchiveHistoryEntry[];
    archivePreview: (entry: ArchiveHistoryEntry) => string;
    formulaPrepare: (
        png: string,
        outputFormat: OutputFormat,
    ) => string | undefined;
    formulaCancel: (id: string) => void;
    formula: (input: {
        archiveId: string;
        png: string;
        rect: PixelRect;
        outputFormat?: OutputFormat;
        preparedId?: string;
        decimalPlaces?: number;
    }) => FormulaResult;
    captureFormulaResult: (id: string) =>
        | (Pick<FormulaResult, "latex" | "displayParts"> & {
              canFill: boolean;
              academyFormat: boolean;
              recognitionWarning?: string;
          })
        | null;
    fillCaptureFormulaResult: (id: string) => WebAnswerPageReceipt | null;
    copyCaptureFormulaResult: (
        id: string,
        partIndex?: number,
        editedPart?: string,
    ) => void;
    state: () => AppState;
    clipboardStatus: () => { available: boolean; confirmedIds: string[] };
    configure: (config: ConfigInput) => PublicConfig;
    setDiagnosticCategories: (
        categories: DiagnosticCategory[],
    ) => DiagnosticCategory[];
    manualFeedbackPreview: () => ManualDiagnosticPreview | null;
    sendManualFeedback: (id: string, image: boolean) => string;
    configureTools: (config: ToolConfigInput) => PublicConfig;
    copy: (id: string, text: string | string[]) => FormulaResult;
    retry: (id: string) => FormulaResult;
    openArchive: () => void;
    capture: (mode?: CaptureMode) => void;
    login: (inviteCode: string) => LoginState;
    connectWebsite: () => void;
    logout: () => LoginState;
    refreshLogin: () => LoginState;
    openPanel: () => void;
    quit: () => void;
    chooseArchive: () => string | null;
};
