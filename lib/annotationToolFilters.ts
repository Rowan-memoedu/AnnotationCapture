export const annotationFilterControls = {
    pixelate: { label: "马赛克", min: 1, max: 20, step: 1, initial: 16 },
    blur: { label: "模糊", min: 0, max: 5, step: 0.1, initial: 1 },
    brightness: { label: "亮度", min: -1, max: 1, step: 0.01, initial: 0 },
    contrast: { label: "对比度", min: -1, max: 1, step: 0.01, initial: 0 },
    saturation: { label: "饱和度", min: -1, max: 1, step: 0.01, initial: 0 },
    hue: { label: "色调", min: -1, max: 1, step: 0.01, initial: 0 },
    noise: { label: "噪点", min: 0, max: 1000, step: 1, initial: 0 },
    gammaR: {
        label: "伽马（红）",
        min: 0.01,
        max: 2.2,
        step: 0.01,
        initial: 1,
    },
    gammaG: {
        label: "伽马（绿）",
        min: 0.01,
        max: 2.2,
        step: 0.01,
        initial: 1,
    },
    gammaB: {
        label: "伽马（蓝）",
        min: 0.01,
        max: 2.2,
        step: 0.01,
        initial: 1,
    },
} as const;

export type AnnotationFilterKey = keyof typeof annotationFilterControls;
export type AnnotationFilterValues = Partial<
    Record<AnnotationFilterKey, number>
>;

export function annotationFilterValue(
    options: AnnotationFilterValues,
    field: AnnotationFilterKey,
) {
    return options[field] ?? annotationFilterControls[field].initial;
}
