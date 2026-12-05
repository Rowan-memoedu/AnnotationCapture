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
