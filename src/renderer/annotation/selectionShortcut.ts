import type { Bounds, Position } from "./lassoGeometry";

export function selectionShortcut(event: KeyboardEvent) {
    if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        (event.target instanceof Element &&
            event.target.closest(
                "input, textarea, select, [contenteditable]:not([contenteditable='false'])",
            ))
    )
        return;
    const key = event.key.toLowerCase();
    if (key === "x" || key === "c" || key === "v") return key;
}

export function trackPastePointer(canvas: HTMLCanvasElement) {
    let pointer: PointerEvent | undefined;
    const remember = (event: PointerEvent) => {
        pointer = event;
    };
    for (const type of [
        "pointerover",
        "pointerdown",
        "pointermove",
        "pointerup",
    ] as const)
        canvas.addEventListener(type, remember, {
            capture: true,
            passive: true,
        });
    return () => {
        if (
            pointer &&
            document.elementFromPoint(pointer.clientX, pointer.clientY) ===
                canvas
        )
            return pointer;
    };
}

export function pasteTranslation(
    content: Bounds,
    target: Position,
    area: Bounds,
) {
    const left = Math.max(
        area.left,
        Math.min(target.x, area.right - (content.right - content.left)),
    );
    const top = Math.max(
        area.top,
        Math.min(target.y, area.bottom - (content.bottom - content.top)),
    );
    return { x: left - content.left, y: top - content.top };
}

// Native paste must run before deciding whether to use the local selection.
// Only a marker goes on the OS clipboard. Scene data stays in this editor.
export function bindCanvasClipboard(
    handle: (
        event: KeyboardEvent | ClipboardEvent,
        key: "c" | "x" | "v",
        image?: File,
    ) => boolean,
) {
    const editable = (target: EventTarget | null) =>
        target instanceof Element &&
        target.closest(
            "input, textarea, select, [contenteditable]:not([contenteditable='false'])",
        );
    document.addEventListener(
        "keydown",
        (event) => {
            const key = selectionShortcut(event);
            if (!key) return;
            // Keep application hotkeys (including injected Ctrl+C after a
            // selection gesture) from handling the same key as the canvas.
            event.stopImmediatePropagation();
            if (event.repeat) {
                event.preventDefault();
                return;
            }
            // Control on macOS has no native clipboard command.
            if (
                event.ctrlKey &&
                /Mac/.test(navigator.platform) &&
                handle(event, key)
            ) {
                event.preventDefault();
            }
        },
        true,
    );
    for (const type of ["copy", "cut", "paste"] as const) {
        document.addEventListener(
            type,
            (event) => {
                if (event.defaultPrevented || editable(event.target)) return;
                const data = event.clipboardData;
                const key = type === "paste" ? "v" : type === "cut" ? "x" : "c";
                const image =
                    key === "v" && data
                        ? Array.from(data.files).find((file) =>
                              file.type.startsWith("image/"),
                          )
                        : undefined;
                if (!handle(event, key, image)) return;
                if (key !== "v")
                    data?.setData("application/x-annotation-selection", "1");
                event.preventDefault();
            },
            true,
        );
    }
}

export async function screenshot(file: File) {
    if (
        !/^image\/(png|jpeg|webp|bmp)$/i.test(file.type) ||
        file.size > 64_000_000
    )
        throw Error("Unsupported or oversized image");
    const bitmap = await createImageBitmap(file);
    const raster = document.createElement("canvas");
    try {
        const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
        raster.width = Math.max(1, Math.round(bitmap.width * scale));
        raster.height = Math.max(1, Math.round(bitmap.height * scale));
        raster
            .getContext("2d")!
            .drawImage(bitmap, 0, 0, raster.width, raster.height);
    } finally {
        bitmap.close();
    }
    return raster;
}

export function fitScreenshot(image: HTMLCanvasElement, area: Bounds) {
    return Math.min(
        1,
        ((area.right - area.left) * 0.8) / image.width,
        ((area.bottom - area.top) * 0.8) / image.height,
    );
}
