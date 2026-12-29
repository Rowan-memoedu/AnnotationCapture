export function normalizeShortcutMode(value) {
    return value === "paper" ? "paper" : "page";
}

export async function getShortcutMode() {
    const {whiteboardShortcutMode}=await chrome.storage.local.get({whiteboardShortcutMode:"page"});
    return normalizeShortcutMode(whiteboardShortcutMode);
}
