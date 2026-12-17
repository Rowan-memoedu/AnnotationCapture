import chroma from "chroma-js";
import { button, ele, input, view } from "dkh-ui";
import {
    type DrawingStyle,
    outputFormatLabels,
    outputFormats,
    type PublicConfig,
    type ToolConfigInput,
} from "../../../lib/annotation";
import {
    type AnnotationFilterKey,
    annotationFilterControls,
    annotationFilterValue,
} from "../../../lib/annotationToolFilters";
import store from "../../../lib/store/renderStore";
import { t } from "../../../lib/translate/translate";
import { shapeTitles } from "./shapeTools";

type OptionValue = boolean | number | string;
type Choice = readonly [value: string, label: string];
type Option = {
    id: string;
    label: string;
    read: (config: PublicConfig) => OptionValue;
    patch: (value: never, config: PublicConfig) => ToolConfigInput;
    choices?: readonly Choice[];
    limits?: readonly [number, number, number?];
    enabled?: (config: PublicConfig) => boolean;
};
type ConfigKey = Exclude<
    keyof ToolConfigInput,
    "whiteboard" | "drawingStyles" | "filterValues"
>;

function field<K extends ConfigKey>(
    key: K,
    id: string,
    label: string,
    options: Partial<Pick<Option, "choices" | "limits" | "enabled">> = {},
): Option {
    return {
        id,
        label,
        read: (config) => config[key],
        patch: (value: PublicConfig[K]) => ({ [key]: value }),
        ...options,
    };
}

function boardField<K extends keyof PublicConfig["whiteboard"]>(
    key: K,
    id: string,
    label: string,
    limits?: Option["limits"],
): Option {
    return {
        id,
        label,
        limits,
        read: (config) => config.whiteboard[key],
        patch: (value: PublicConfig["whiteboard"][K]) => ({
            whiteboard: { [key]: value },
        }),
        enabled:
            key === "enabled"
                ? undefined
                : (config) => config.whiteboard.enabled,
    };
}

const drawingTools = [
    "eraser",
    "spray",
    ...Object.keys(shapeTitles),
    "text",
    "number",
    "mask",
] as const;

export function drawingStyle(config: PublicConfig, key: string) {
    inherited ??= readInheritedStyles(store);
    const { styles, defaults } = inherited;
    const legacy = styles[key as keyof typeof styles];
    const free = ["eraser", "spray", "free"].includes(key);
    return {
        color: legacy?.sc ?? (free ? defaults.画笔颜色 : defaults.边框颜色),
        fill: legacy?.fc ?? defaults.填充颜色,
        width: legacy?.sw ?? (free ? defaults.画笔粗细 : defaults.边框宽度),
        shadow: legacy?.shadow ?? 0,
        ...config.drawingStyles[key],
    };
}

let inherited: ReturnType<typeof readInheritedStyles> | undefined;
function readInheritedStyles(source: Pick<typeof store, "get">) {
    return {
        styles: source.get("图像编辑.形状属性"),
        defaults: source.get("图像编辑.默认属性"),
    };
}
export function initializeDrawingStyles(source: Pick<typeof store, "get">) {
    inherited = readInheritedStyles(source);
}

function styleField<K extends keyof DrawingStyle>(
    tool: string,
    key: K,
    label: string,
    limits?: Option["limits"],
): Option {
    return {
        id: `ac-${tool}-${key}`,
        label,
        limits,
        read: (config) => drawingStyle(config, tool)[key],
        patch: (value: NonNullable<DrawingStyle[K]>, config) => ({
            drawingStyles: {
                [tool]: {
                    [key]:
                        typeof value === "string"
                            ? chroma(value)
                                  .alpha(
                                      chroma(
                                          drawingStyle(config, tool)[
                                              key
                                          ] as string,
                                      ).alpha(),
                                  )
                                  .hex()
                            : value,
                },
            },
        }),
    };
}

function opacityField(tool: string, key: "color" | "fill"): Option {
    return {
        id: `ac-${tool}-${key}-opacity`,
        label: key === "color" ? "边框不透明度" : "填充不透明度",
        limits: [0, 100],
        read: (config) =>
            Math.round(chroma(drawingStyle(config, tool)[key]).alpha() * 100),
        patch: (value: number, config) => ({
            drawingStyles: {
                [tool]: {
                    [key]: chroma(drawingStyle(config, tool)[key])
                        .alpha(value / 100)
                        .hex(),
                },
            },
        }),
    };
}

const color = field("penColor", "ac-pen-color", "画笔颜色");
const width = field("penWidth", "ac-pen-width-setting", "画笔粗细", {
    limits: [1, 50],
});
const pressure = [
    field("pressureEnabled", "ac-pressure-enabled", "启用笔压"),
    field("pressureSensitivity", "ac-pressure-sensitivity", "压感灵敏度", {
        limits: [1, 100],
        enabled: (config) => config.pressureEnabled,
    }),
];
const formulaFont = field("formulaFont", "ac-formula-font", "公式字体", {
    choices: [
        ["stix2", "STIX2"],
        ["newcm", "New Computer Modern"],
    ],
});
const magnifier = field(
    "showMagnifier",
    "ac-show-magnifier",
    "批注时显示放大框",
);
const styles = Object.fromEntries(
    drawingTools.map((tool) => [
        tool,
        [
            ...(tool === "eraser"
                ? []
                : [
                      styleField(
                          tool,
                          "color",
                          tool === "spray" ? "画笔颜色" : "边框颜色",
                      ),
                      opacityField(tool, "color"),
                  ]),
            ...(!["eraser", "spray", "line", "polyline", "arrow"].includes(tool)
                ? [
                      styleField(tool, "fill", "填充颜色"),
                      opacityField(tool, "fill"),
                  ]
                : []),
            styleField(tool, "width", "画笔粗细", [1, 50]),
        ],
    ]),
);

const lasso = field("lassoRule", "ac-lasso-rule", "自由圈选规则", {
    choices: [
        ["intersect", "碰到即选中"],
        ["contain", "完全包含才选中"],
    ],
});
const recognition = [
    field("outputFormat", "ac-default-output-format", "识别输出格式", {
        choices: outputFormats.map((format) => [
            format,
            outputFormatLabels[format],
        ]),
    }),
    field(
        "exitAfterRecognition",
        "ac-exit-after-recognition",
        "识别后自动退出",
    ),
];
const decimal = field(
    "calculatorDecimalPlaces",
    "ac-calculator-decimal-places",
    "计算器小数位数",
    { limits: [0, 14] },
);
const whiteboard = [
    boardField("enabled", "ac-whiteboard-enabled", "自动识别页面空白区域"),
    boardField(
        "autoOpen",
        "ac-whiteboard-auto-open",
        "全屏批注时自动开启智能白板",
    ),
    boardField("includeTaskbar", "ac-whiteboard-taskbar", "允许覆盖电脑任务栏"),
    boardField(
        "includeWindowChrome",
        "ac-whiteboard-chrome",
        "允许覆盖窗口顶部信息和窗口按钮",
    ),
    boardField("maxRects", "ac-whiteboard-limit", "白板矩形数量上限", [1, 20]),
];
const pen = [
    color,
    width,
    ...pressure,
    styleField("free", "shadow", "画笔阴影", [0, 20]),
    field("scribbleEnabled", "ac-scribble-enabled", "涂抹删除"),
    field("holdShapeEnabled", "ac-hold-shape-enabled", "长按规整形状"),
    magnifier,
];

type Section = { title: string; fields: Option[] };
const shapeSections = Object.fromEntries(
    drawingTools.map((tool) => [
        tool,
        {
            title:
                shapeTitles[tool as keyof typeof shapeTitles]?.[0] ??
                (
                    {
                        eraser: "橡皮",
                        spray: "喷刷",
                        text: "文字",
                        number: "序号",
                        mask: "遮罩",
                    } as Record<string, string>
                )[tool],
            fields: styles[tool],
        },
    ]),
);
const filterFields = Object.fromEntries(
    (Object.keys(annotationFilterControls) as AnnotationFilterKey[]).map(
        (key) => {
            const { label, min, max, step } = annotationFilterControls[key];
            const option: Option = {
                id: `ac-filter-${key}`,
                label,
                limits: [min, max, step],
                read: (config) =>
                    annotationFilterValue(config.filterValues, key),
                patch: (value: number) => ({ filterValues: { [key]: value } }),
            };
            return [key, option];
        },
    ),
);

export const toolSections: Record<string, Section> = {
    free: { title: "画笔", fields: pen },
    formula: { title: "公式画笔", fields: [formulaFont] },
    lasso: { title: "套索", fields: [lasso] },
    ...shapeSections,
    filters: { title: "滤镜", fields: Object.values(filterFields) },
    whiteboard: { title: "快速白板", fields: whiteboard },
    recognition: { title: "选区识别", fields: [...recognition, decimal] },
};

export function mergeToolChanges(
    config: ToolConfigInput,
    patch: ToolConfigInput,
): ToolConfigInput {
    const drawingStyles = { ...config.drawingStyles };
    for (const [key, style] of Object.entries(patch.drawingStyles ?? {}))
        drawingStyles[key] = { ...drawingStyles[key], ...style };
    return {
        ...config,
        ...patch,
        whiteboard: { ...config.whiteboard, ...patch.whiteboard },
        drawingStyles,
        filterValues: { ...config.filterValues, ...patch.filterValues },
    };
}

export function mergeToolOptions(
    config: PublicConfig,
    patch: ToolConfigInput,
): PublicConfig {
    return {
        ...config,
        ...mergeToolChanges(config, patch),
        whiteboard: { ...config.whiteboard, ...patch.whiteboard },
    };
}
export function toolFields(
    tool: string,
    config: PublicConfig,
    mode: "panel" | "capture",
    change: (patch: ToolConfigInput, tool: string) => void,
) {
    const group = view().class("ac-tool-fields");
    const section = toolSections[tool];
    let current = config;
    const options =
        mode === "capture" && tool === "formula"
            ? [...pen, formulaFont, ...recognition, decimal]
            : mode === "capture" && tool === "gamma"
              ? [filterFields.gammaR, filterFields.gammaG, filterFields.gammaB]
              : mode === "capture" && tool === "submit"
                ? [decimal]
                : mode === "capture" && tool === "crop"
                  ? [magnifier]
                  : (section?.fields ??
                    (filterFields[tool] ? [filterFields[tool]] : []));
    const sync: ((next: PublicConfig) => void)[] = [];
    for (const option of options) {
        const label = t(option.label);
        const initial = option.read(config);
        const owner =
            tool === "formula" && pen.includes(option) ? "free" : tool;
        const update = (value: OptionValue) =>
            change(option.patch(value as never, current), owner);
        if (mode === "capture" && option === lasso) {
            const choices = view("x").class("ac-toolbar-group").attr({
                id: "ac-lasso-options",
                role: "group",
                ariaLabel: label,
            });
            for (const [value, title] of option.choices!) {
                const control = button(t(title))
                    .class("ac-button")
                    .attr({
                        id: `ac-lasso-${value}`,
                    })
                    .on("click", () => update(value));
                choices.add(control);
                sync.push((next) =>
                    control.el.setAttribute(
                        "aria-pressed",
                        String(option.read(next) === value),
                    ),
                );
            }
            group.add(choices);
            continue;
        }
        const id = mode === "panel" ? option.id : `${option.id}-capture`;
        const labelEl = ele("label")
            .class("ac-tool-field")
            .attr({ htmlFor: id });
        if (option.choices) {
            const control = ele("select")
                .class("ac-field")
                .attr({ id })
                .add(
                    option.choices.map(([value, title]) =>
                        ele("option").attr({ value }).add(t(title)),
                    ),
                )
                .on("change", () => update(control.el.value));
            group.add(labelEl.add([label, control]));
            sync.push((next) => {
                control.el.value = String(option.read(next));
            });
            continue;
        }
        const kind =
            typeof initial === "boolean"
                ? "checkbox"
                : option.limits
                  ? "number"
                  : "color";
        const control = input(kind).attr({ id });
        if (kind === "number") {
            const [min, max, step = 1] = option.limits!;
            control.class("ac-field").attr({
                min: String(min),
                max: String(max),
                step: String(step),
                required: true,
            });
        }
        control.on("input", () => {
            control.el.setAttribute(
                "aria-invalid",
                String(!control.el.validity.valid),
            );
            if (kind === "checkbox") update(control.el.checked);
            else if (kind === "color") update(control.el.value);
            else if (control.el.validity.valid)
                update(control.el.valueAsNumber);
        });
        group.add(
            labelEl.add(
                kind === "checkbox" ? [control, label] : [label, control],
            ),
        );
        sync.push((next) => {
            const value = option.read(next);
            if (kind === "checkbox") control.el.checked = value === true;
            else
                control.el.value =
                    kind === "color"
                        ? chroma(String(value)).hex("rgb")
                        : String(value);
            control.el.disabled = option.enabled?.(next) === false;
        });
    }
    function refresh(next: PublicConfig) {
        current = next;
        for (const update of sync) update(next);
    }
    refresh(config);
    return {
        element: group.el,
        refresh,
        hasOptions: options.length > 0,
        defaults: () =>
            options.reduce<ToolConfigInput>(
                (patch, option) =>
                    mergeToolChanges(
                        patch,
                        option.patch(option.read(current) as never, current),
                    ),
                {},
            ),
    };
}
