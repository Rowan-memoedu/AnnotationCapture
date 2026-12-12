const toggle = document.getElementById("focus-mode");
const status = document.getElementById("save-status");

try {
    const { academyFocusMode } = await chrome.storage.local.get({ academyFocusMode: true });
    toggle.checked = academyFocusMode !== false;
    toggle.disabled = false;
} catch {
    status.textContent = "无法读取设置，请刷新后重试。";
}

toggle.addEventListener("change", async () => {
    const enabled = toggle.checked;
    toggle.disabled = true;
    status.textContent = "保存中…";
    try {
        await chrome.storage.local.set({ academyFocusMode: enabled });
        status.textContent = enabled ? "专注模式已开启。" : "专注模式已关闭。";
    } catch {
        toggle.checked = !enabled;
        status.textContent = "无法保存设置，请重试。";
    } finally {
        toggle.disabled = false;
    }
});
