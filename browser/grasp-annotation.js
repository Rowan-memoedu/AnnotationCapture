export const graspRoot = "https://memoedu.github.io/GraspMemoEdu-Pages/";

// Chromium serializes this function into the top frame's isolated world.
// Recheck the URL and focus there in case the tab navigated during routing.
export function openPageAnnotation(root, until) {
    if (!location.href.startsWith(root) || document.visibilityState !== "visible" ||
        !document.hasFocus() || !Number.isFinite(until) || Date.now() >= until) return false;
    return !window.dispatchEvent(new Event("graspmemoedu:annotate-page", { cancelable: true }));
}
