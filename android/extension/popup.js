const api = globalThis.browser ?? chrome;
const pair = document.querySelector("#pair"),
    status = document.querySelector("#status");
api.storage.local.get("pair").then((value) => {
    if (value.pair) pair.placeholder = "已配对";
});
document.querySelector("#save").onclick = async () => {
    if (!/^[A-Za-z0-9_-]{32}$/.test(pair.value.trim())) {
        status.textContent = "请粘贴安卓批注工具提供的配对码";
        return;
    }
    await api.storage.local.set({ pair: pair.value.trim() });
    pair.value = "";
    pair.placeholder = "已配对";
    status.textContent = "已保存";
};
document.querySelector("#bind").onclick = async () => {
    try {
        const result = await api.runtime.sendMessage({ kind: "select" });
        status.textContent = result?.ok
            ? "已选定。请在两分钟内下拉快捷设置，点「原题批注」。"
            : result.error;
    } catch (error) {
        status.textContent = error.message;
    }
};
