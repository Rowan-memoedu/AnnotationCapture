let installed = false;
async function install() {
    try {
        installed = await chrome.runtime.sendMessage("academy-task-document") === true;
    } catch {
        // The worker may still be starting when the task document is created.
    }
}
void install();
document.addEventListener("DOMContentLoaded", () => {
    if (!installed) void install();
}, { once: true });
