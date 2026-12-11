import { siteAdapter, siteMatches } from "./sites.mjs";

let port;
let binding;
let bindingGeneration = 0;
let reconnectTimer;
let reconnectAttempt = 0;
const reconnectDelays = [350, 1000, 3000, 8000];

async function activeTab() {
    const [tab] = await chrome.tabs.query({
        active: true,
        lastFocusedWindow: true,
        url: siteMatches,
    });
    return tab;
}

async function execute(channel, message) {
    const tab = await activeTab();
    if (port !== channel) throw Error("浏览器连接已更新");
    const site = siteAdapter(tab?.url);
    if (!tab || !site) throw Error("当前浏览器标签页没有受支持的题目");
    if (message.action === "bind") {
        const generation = ++bindingGeneration;
        binding = undefined;
        const partial = message.partial === true;
        const dropdown = message.dropdown === true;
        const win = await chrome.windows.get(tab.windowId);
        const p = message.point;
        if (
            !win.focused ||
            (p &&
                (p.x < win.left ||
                    p.y < win.top ||
                    p.x >= win.left + win.width ||
                    p.y >= win.top + win.height))
        )
            throw Error("请将原题置于当前屏幕，再开始批注");
        const [frames, zoom] = await Promise.all([chrome.scripting.executeScript({
            target: { tabId: tab.id },
            world: "MAIN",
            func: site.question,
            args: [null, [], false, { partial, dropdown }],
        }), chrome.tabs.getZoom(tab.id)]);
        const [frame] = frames;
        if (generation !== bindingGeneration)
            throw Error("批注请求已切换，请重新进入批注");
        if (!frame?.result?.snapshot)
            throw Error(frame?.result?.error || "当前题目未提供可填写的控件");
        binding = {
            token: crypto.randomUUID(),
            tabId: tab.id,
            windowId: tab.windowId,
            documentId: frame.documentId,
            siteId: site.id,
            snapshot: frame.result.snapshot,
            partial,
            dropdown,
        };
        const {viewport, fieldBoxes} = frame.result;
        const inset = viewport ? Math.max(0, (win.width - viewport.width * zoom) / 2) : 0;
        return {
            token: binding.token,
            siteId: binding.siteId,
            partial,
            context: frame.result.fillContext ?? binding.snapshot.context,
            fieldBoxSpace: viewport ? "screen" : undefined,
            fieldBoxes: viewport && fieldBoxes?.map(box => ({
                id: box.id,
                x: win.left + inset + box.x * zoom,
                y: win.top + win.height - inset - (viewport.height - box.y) * zoom,
                width: box.width * zoom,
                height: box.height * zoom,
            })),
        };
    }
    if (
        message.action !== "fill" ||
        !binding ||
        message.token !== binding.token ||
        tab.id !== binding.tabId ||
        tab.windowId !== binding.windowId ||
        site.id !== binding.siteId
    )
        throw Error("题目或标签页已切换，请重新进入批注");
    const target = { tabId: tab.id, documentIds: [binding.documentId] };
    const [frame] = await chrome.scripting.executeScript({
        target,
        world: "MAIN",
        func: site.question,
        args: [
            binding.snapshot,
            message.answers,
            message.detailed === true,
            { partial: binding.partial, dropdown: binding.dropdown, overwriteIds: message.overwriteIds },
        ],
    });
    if (frame?.result?.conflicts?.length) return frame.result;
    if (!frame?.result?.filled)
        throw Error(frame?.result?.error || "未能回读网页中的答案");
    return frame.result;
}

async function connect() {
    if (port) return;
    const tab = await activeTab();
    if (!tab || port) return;
    // Keep the host ID compatible with already installed desktop versions.
    const channel = chrome.runtime.connectNative(
        "edu.memo.annotationcapture.mathacademy",
    );
    port = channel;
    channel.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (port === channel) {
            port = undefined;
            binding = undefined;
            bindingGeneration++;
            scheduleReconnect();
        }
    });
    channel.onMessage.addListener(async (message) => {
        if (port !== channel || !message || typeof message.id !== "string") return;
        reconnectAttempt = 0;
        let response;
        try {
            response = { id: message.id, result: await execute(channel, message) };
        } catch (error) {
            response = {
                id: message.id,
                error: String(error.message).slice(0, 300),
            };
        }
        if (port === channel) {
            try {
                channel.postMessage(response);
            } catch {
                // The native process can close before Chromium delivers onDisconnect.
            }
        }
    });
}

function scheduleReconnect() {
    if (reconnectTimer !== undefined || reconnectAttempt >= reconnectDelays.length)
        return;
    reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        connect().catch(scheduleReconnect);
    }, reconnectDelays[reconnectAttempt++]);
}

const wake = () => {
    if (!port && reconnectTimer === undefined) {
        reconnectAttempt = 0;
        void connect().catch(scheduleReconnect);
    }
};
chrome.tabs.onActivated.addListener(wake);
chrome.tabs.onUpdated.addListener((_id, change) => {
    if (change.url || change.status === "complete") wake();
});
chrome.windows.onFocusChanged.addListener((id) => {
    if (id !== chrome.windows.WINDOW_ID_NONE) wake();
});
chrome.alarms.onAlarm.addListener(wake);
chrome.runtime.onInstalled.addListener(() => {
    chrome.alarms.create("reconnect", { periodInMinutes: 1 });
    wake();
});
chrome.runtime.onStartup.addListener(() => {
    chrome.alarms.create("reconnect", { periodInMinutes: 1 });
    wake();
});
wake();
