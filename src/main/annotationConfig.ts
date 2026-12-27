import { randomUUID } from "node:crypto";
import {
    existsSync,
    mkdirSync,
    readFileSync,
    renameSync,
    writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { app, safeStorage } from "electron";
import type {
    ConfigInput,
    DiagnosticCategory,
    DiagnosticConsent,
    DrawingStyles,
    FormulaFont,
    LassoRule,
    LoginSession,
    OcrProvider,
    PublicConfig,
    ToolConfigInput,
} from "../../lib/annotation";
import {
    diagnosticCategories,
    type OutputFormat,
    ocrProviders,
    outputFormats,
} from "../../lib/annotation";
import {
    type AnnotationFilterValues,
    annotationFilterControls,
} from "../../lib/annotationToolFilters";
import {
    type WhiteboardSettings,
    whiteboardSettings,
} from "../../lib/whiteboard";

type StoredConfig = {
    whiteboard: WhiteboardSettings;
    whiteboardAutoOpenReset: boolean;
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
    filterValues: AnnotationFilterValues;
    showMagnifier: boolean;
    exitAfterRecognition: boolean;
    overwriteWebAnswers: boolean;
    outputFormat: OutputFormat;
    calculatorDecimalPlaces: number;
    ocrProvider?: OcrProvider;
    formulaFont: FormulaFont;
    lassoRule: LassoRule;
    archiveRetentionDays: number;
    diagnosticConsent?: DiagnosticConsent;
    encryptedSession?: string;
    blockBoardLink?: boolean;
};

export class AnnotationConfig {
    private config: StoredConfig;
    private file: string;
    constructor(dataRoot: string, archiveRoot: string) {
        this.file = join(dataRoot, "annotation-settings.json");
        this.config = {
            whiteboard: whiteboardSettings(),
            whiteboardAutoOpenReset: true,
            archiveRoot,
            shortcut: "Control+Alt+S",
            fullShortcut: "Alt+W",
            ocrShortcut: "Control+Alt+O",
            penColor: "#ff0000",
            penWidth: 2,
            pressureEnabled: true,
            pressureSensitivity: 50,
            scribbleEnabled: true,
            holdShapeEnabled: true,
            drawingStyles: {},
            filterValues: {},
            showMagnifier: false,
            exitAfterRecognition: false,
            overwriteWebAnswers: false,
            outputFormat: "latex",
            calculatorDecimalPlaces: 3,
            formulaFont: "stix2",
            lassoRule: "intersect",
            archiveRetentionDays: 7,
        };
        if (existsSync(this.file)) {
            const stored: Partial<StoredConfig> = JSON.parse(
                readFileSync(this.file, "utf8"),
            );
            this.config = {
                ...this.config,
                ...stored,
            };
            if (stored.whiteboardAutoOpenReset !== true) {
                this.persist({
                    ...this.config,
                    whiteboard: whiteboardSettings({
                        ...stored.whiteboard,
                        autoOpen: false,
                    }),
                    whiteboardAutoOpenReset: true,
                });
            }
        }
        this.config.whiteboard = whiteboardSettings(this.config.whiteboard);
        this.config.holdShapeEnabled = this.config.holdShapeEnabled !== false;
        this.config.exitAfterRecognition =
            this.config.exitAfterRecognition === true;
        this.config.overwriteWebAnswers =
            this.config.overwriteWebAnswers === true;
        if (!validDecimalPlaces(this.config.calculatorDecimalPlaces))
            this.config.calculatorDecimalPlaces = 3;
        if (
            this.config.ocrProvider !== undefined &&
            !ocrProviders.includes(this.config.ocrProvider)
        )
            delete this.config.ocrProvider;
    }
    session(): LoginSession | null {
        if (!this.config.encryptedSession) return null;
        try {
            const value = JSON.parse(
                safeStorage.decryptString(
                    Buffer.from(this.config.encryptedSession, "base64"),
                ),
            );
            if (
                typeof value.token !== "string" ||
                typeof value.accountId !== "string" ||
                typeof value.label !== "string"
            )
                return null;
            return value;
        } catch {
            return null;
        }
    }
    diagnostics(): DiagnosticConsent {
        return Object.fromEntries(
            diagnosticCategories.flatMap((category) => {
                const epoch = this.config.diagnosticConsent?.[category];
                return typeof epoch === "string" &&
                    /^[0-9a-f-]{36}$/.test(epoch)
                    ? [[category, epoch]]
                    : [];
            }),
        );
    }
    setDiagnostics(categories: DiagnosticCategory[]) {
        if (
            !Array.isArray(categories) ||
            categories.length > diagnosticCategories.length ||
            !categories.every((category) =>
                diagnosticCategories.includes(category),
            )
        )
            throw new Error("诊断上传选项无效");
        const consent = this.diagnostics();
        this.persist({
            ...this.config,
            diagnosticConsent: Object.fromEntries(
                diagnosticCategories
                    .filter((category) => categories.includes(category))
                    .map((category) => [
                        category,
                        consent[category] ?? randomUUID(),
                    ]),
            ),
        });
        return this.public().diagnosticCategories;
    }
    public(): PublicConfig {
        const consent = this.diagnostics();
        return {
            whiteboard: { ...this.config.whiteboard },
            archiveRoot: this.config.archiveRoot,
            shortcut: this.config.shortcut,
            fullShortcut: this.config.fullShortcut,
            ocrShortcut: this.config.ocrShortcut,
            penColor: this.config.penColor,
            penWidth: this.config.penWidth,
            pressureEnabled: this.config.pressureEnabled,
            pressureSensitivity: this.config.pressureSensitivity,
            scribbleEnabled: this.config.scribbleEnabled,
            holdShapeEnabled: this.config.holdShapeEnabled,
            drawingStyles: structuredClone(this.config.drawingStyles),
            filterValues: { ...this.config.filterValues },
            showMagnifier: this.config.showMagnifier,
            exitAfterRecognition: this.config.exitAfterRecognition,
            overwriteWebAnswers: this.config.overwriteWebAnswers,
            outputFormat: this.config.outputFormat,
            calculatorDecimalPlaces: this.config.calculatorDecimalPlaces,
            ocrProvider: this.config.ocrProvider,
            formulaFont: this.config.formulaFont,
            lassoRule: this.config.lassoRule,
            archiveRetentionDays: this.config.archiveRetentionDays,
            diagnosticCategories: diagnosticCategories.filter(
                (category) => consent[category],
            ),
            version: app.getVersion(),
        };
    }
    saveTools(input: ToolConfigInput) {
        return this.save({
            ...input,
            archiveRoot: this.config.archiveRoot,
            shortcut: this.config.shortcut,
            fullShortcut: this.config.fullShortcut,
            ocrShortcut: this.config.ocrShortcut,
        });
    }
    save(input: ConfigInput): PublicConfig {
        const whiteboard = whiteboardSettings({
            ...this.config.whiteboard,
            ...input.whiteboard,
        });
        if (
            input.pressureEnabled !== undefined &&
            typeof input.pressureEnabled !== "boolean"
        )
            throw new Error("压感开关无效");
        if (
            input.pressureSensitivity !== undefined &&
            (!Number.isInteger(input.pressureSensitivity) ||
                input.pressureSensitivity < 1 ||
                input.pressureSensitivity > 100)
        )
            throw new Error("压感灵敏度须为 1 到 100");
        if (
            input.scribbleEnabled !== undefined &&
            typeof input.scribbleEnabled !== "boolean"
        )
            throw new Error("涂抹删除设置无效");
        if (
            input.holdShapeEnabled !== undefined &&
            typeof input.holdShapeEnabled !== "boolean"
        )
            throw new Error("长按规整形状设置无效");
        const drawingStyles = { ...this.config.drawingStyles };
        const filterValues = { ...this.config.filterValues };
        for (const key of Object.keys(
            input.filterValues ?? {},
        ) as (keyof AnnotationFilterValues)[]) {
            const control = annotationFilterControls[key];
            const value = input.filterValues?.[key];
            if (
                !Object.hasOwn(annotationFilterControls, key) ||
                value === undefined ||
                !Number.isFinite(value) ||
                value < control.min ||
                value > control.max
            )
                throw new Error("滤镜设置值无效");
            filterValues[key] = value;
        }
        for (const [tool, style] of Object.entries(input.drawingStyles ?? {})) {
            if (
                !/^(free|eraser|spray|rect|ellipse|diamond|circle|line|arrow|polyline|polygon|text|number|mask)$/.test(
                    tool,
                )
            )
                throw new Error("绘图工具无效");
            if (
                [style.color, style.fill].some(
                    (value) =>
                        value !== undefined &&
                        !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value),
                )
            )
                throw new Error("绘图颜色无效");
            if (
                style.width !== undefined &&
                (!Number.isInteger(style.width) ||
                    style.width < 1 ||
                    style.width > 50)
            )
                throw new Error("绘图粗细须为 1 到 50");
            if (
                style.shadow !== undefined &&
                (!Number.isInteger(style.shadow) ||
                    style.shadow < 0 ||
                    style.shadow > 20)
            )
                throw new Error("画笔阴影须为 0 到 20");
            drawingStyles[tool] = { ...drawingStyles[tool], ...style };
        }
        if (
            input.archiveRetentionDays !== undefined &&
            (!Number.isInteger(input.archiveRetentionDays) ||
                input.archiveRetentionDays < 0 ||
                input.archiveRetentionDays > 3650)
        )
            throw new Error("存档保留天数须为 0 到 3650；0 表示永久保留");
        if (
            input.lassoRule !== undefined &&
            !["intersect", "contain"].includes(input.lassoRule)
        )
            throw new Error("自由圈选规则无效");
        if (
            input.formulaFont !== undefined &&
            !["stix2", "newcm"].includes(input.formulaFont)
        )
            throw new Error("公式字体无效");
        if (!isAbsolute(input.archiveRoot) || !input.archiveRoot.trim())
            throw new Error("归档目录必须是绝对路径");
        if (
            ![
                input.shortcut,
                input.fullShortcut,
                input.ocrShortcut ?? this.config.ocrShortcut,
            ].every((key) => typeof key === "string" && key.length <= 80)
        )
            throw new Error("快捷键无效");
        if (
            input.penColor !== undefined &&
            !/^#[0-9a-f]{6}$/i.test(input.penColor)
        )
            throw new Error("画笔颜色无效");
        if (
            input.showMagnifier !== undefined &&
            typeof input.showMagnifier !== "boolean"
        )
            throw new Error("放大框设置无效");
        if (
            input.exitAfterRecognition !== undefined &&
            typeof input.exitAfterRecognition !== "boolean"
        )
            throw new Error("识别后退出设置无效");
        if (
            input.overwriteWebAnswers !== undefined &&
            typeof input.overwriteWebAnswers !== "boolean"
        )
            throw new Error("网页答题覆盖设置无效");
        if (
            input.outputFormat !== undefined &&
            !outputFormats.includes(input.outputFormat)
        )
            throw new Error("识别输出格式无效");
        if (
            input.calculatorDecimalPlaces !== undefined &&
            !validDecimalPlaces(input.calculatorDecimalPlaces)
        )
            throw new Error("小数位数须为 0 到 14");
        if (
            input.ocrProvider !== undefined &&
            !ocrProviders.includes(input.ocrProvider)
        )
            throw new Error("识别服务无效");
        if (
            input.penWidth !== undefined &&
            (!Number.isInteger(input.penWidth) ||
                input.penWidth < 1 ||
                input.penWidth > 50)
        )
            throw new Error("画笔粗细须为 1 到 50");
        const next: StoredConfig = {
            ...this.config,
            whiteboard,
            archiveRoot: input.archiveRoot,
            shortcut: input.shortcut,
            fullShortcut: input.fullShortcut,
            ocrShortcut: input.ocrShortcut ?? this.config.ocrShortcut,
            penColor: input.penColor ?? this.config.penColor,
            penWidth: input.penWidth ?? this.config.penWidth,
            pressureEnabled:
                input.pressureEnabled ?? this.config.pressureEnabled,
            pressureSensitivity:
                input.pressureSensitivity ?? this.config.pressureSensitivity,
            scribbleEnabled:
                input.scribbleEnabled ?? this.config.scribbleEnabled,
            holdShapeEnabled:
                input.holdShapeEnabled ?? this.config.holdShapeEnabled,
            drawingStyles,
            filterValues,
            showMagnifier: input.showMagnifier ?? this.config.showMagnifier,
            exitAfterRecognition:
                input.exitAfterRecognition ?? this.config.exitAfterRecognition,
            overwriteWebAnswers:
                input.overwriteWebAnswers ?? this.config.overwriteWebAnswers,
            outputFormat: input.outputFormat ?? this.config.outputFormat,
            calculatorDecimalPlaces:
                input.calculatorDecimalPlaces ??
                this.config.calculatorDecimalPlaces,
            ocrProvider: input.ocrProvider ?? this.config.ocrProvider,
            formulaFont: input.formulaFont ?? this.config.formulaFont,
            lassoRule: input.lassoRule ?? this.config.lassoRule,
            archiveRetentionDays:
                input.archiveRetentionDays ?? this.config.archiveRetentionDays,
        };
        this.persist(next);
        return this.public();
    }
    setExitAfterRecognition(enabled: boolean) {
        if (typeof enabled !== "boolean") throw new Error("识别后退出设置无效");
        this.persist({ ...this.config, exitAfterRecognition: enabled });
        return this.config.exitAfterRecognition;
    }
    saveSession(session: LoginSession) {
        if (!safeStorage.isEncryptionAvailable())
            throw new Error("系统凭据加密不可用，无法保存登录状态");
        this.persist({
            ...this.config,
            blockBoardLink: false,
            encryptedSession: safeStorage
                .encryptString(JSON.stringify(session))
                .toString("base64"),
        });
    }
    clearSession() {
        const next = { ...this.config, blockBoardLink: true };
        delete next.encryptedSession;
        this.persist(next);
    }
    boardLinkBlocked() {
        return !!this.config.blockBoardLink;
    }
    requestBoardLink() {
        this.persist({ ...this.config, blockBoardLink: false });
    }
    private persist(next: StoredConfig) {
        mkdirSync(dirname(this.file), { recursive: true });
        const temporary = `${this.file}.tmp`;
        writeFileSync(temporary, JSON.stringify(next, null, 2));
        renameSync(temporary, this.file);
        this.config = next;
    }
}

function validDecimalPlaces(value: number) {
    return Number.isInteger(value) && value >= 0 && value <= 14;
}
