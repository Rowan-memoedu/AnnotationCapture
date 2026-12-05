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
