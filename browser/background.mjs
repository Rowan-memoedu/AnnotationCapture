import { graspRoot, openPageAnnotation } from "./grasp-annotation.js";
import { siteAdapter, siteMatches } from "./sites.mjs";

let port;
let binding;
let bindingGeneration = 0;
let reconnectTimer;
let reconnectAttempt = 0;
let nextProbe = 0;
const probeInterval = 30000;
let focusedWindow;
let focusRevision = 0;
let lastBlur;
const reconnectDelays = [350, 1000, 3000, 8000];

async function browserWindow() {
    const observed = focusRevision;
    const win = await chrome.windows.getLastFocused({
        windowTypes: ["normal"],
    });
    if (win.focused && observed === focusRevision) focusedWindow = win.id;
    return win;
}

function wasFocused(win, capturedAt) {
    if (win.focused) return true;
    return Number.isFinite(capturedAt) && lastBlur?.id === win.id &&
        capturedAt <= lastBlur.at && lastBlur.at - capturedAt <= 750;
}

async function readQuestion(tab, site, partial, dropdown, stillCurrent) {
    let frame;
    for (const delay of [0, 80, 160, 320]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        if (!stillCurrent()) throw Error("批注请求已切换，请重新进入批注");
        [frame] = await chrome.scripting.executeScript({
            target: frame?.documentId
                ? { tabId: tab.id, documentIds: [frame.documentId] }
                : { tabId: tab.id },
            injectImmediately: true,
            world: "MAIN",
            func: site.question,
            args: [null, [], false, { partial, dropdown }],
        });
        if (!frame?.result?.loading) break;
    }
    return frame;
}

async function execute(channel, message) {
    if (message.action === "annotatePage") {
        const win = await chrome.windows.getLastFocused();
        if (!win.focused) return false;
        const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
        if (!tab?.url?.startsWith(graspRoot) || port !== channel || Date.now() >= message.until) return false;
        // Open tabs lose their static message listeners when the extension reloads.
        const [frame] = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            injectImmediately: true,
            world: "ISOLATED",
            func: openPageAnnotation,
            args: [graspRoot, message.until],
        }).catch(() => []);
        return frame?.result === true;
    }
    const generation = message.action === "bind" ? ++bindingGeneration : bindingGeneration;
    if (message.action === "bind") binding = undefined;
    const [win, [tab]] = await Promise.all([
        browserWindow(),
        chrome.tabs.query({ active: true, lastFocusedWindow: true, url: siteMatches }),
    ]);
    if (port !== channel) throw Error("浏览器连接已更新");
    const site = siteAdapter(tab?.url);
    if (!tab || !site || tab.windowId !== win.id)
        throw Error("当前浏览器标签页没有受支持的题目");
    if (message.action === "bind") {
        const partial = message.partial === true;
        const dropdown = message.dropdown === true;
        const p = message.point;
        if (
            !wasFocused(win, message.capturedAt) ||
            (p &&
                (p.x < win.left ||
                    p.y < win.top ||
                    p.x >= win.left + win.width ||
                    p.y >= win.top + win.height))
        )
            throw Error("请将原题置于当前屏幕，再开始批注");
        const stillCurrent = () => port === channel && generation === bindingGeneration;
        const [frame, zoom] = await Promise.all([
            readQuestion(tab, site, partial, dropdown, stillCurrent),
            chrome.tabs.getZoom(tab.id),
        ]);
        if (!stillCurrent())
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
    const current = binding;
    if (
        message.action !== "fill" ||
        !current ||
        generation !== bindingGeneration ||
        message.token !== current.token ||
        tab.id !== current.tabId ||
        tab.windowId !== current.windowId ||
        site.id !== current.siteId
    )
        throw Error("题目或标签页已切换，请重新进入批注");
    const target = { tabId: tab.id, documentIds: [current.documentId] };
    const [frame] = await chrome.scripting.executeScript({
        target,
        injectImmediately: true,
        world: "MAIN",
        func: site.question,
        args: [
            current.snapshot,
            message.answers,
            message.detailed === true,
            { partial: current.partial, dropdown: current.dropdown, overwriteIds: message.overwriteIds },
        ],
    });
    if (frame?.result?.conflicts?.length) return frame.result;
    if (!frame?.result?.filled)
        throw Error(frame?.result?.error || "未能回读网页中的答案");
    return frame.result;
}

async function connect() {
    if (port) return;
    // Keep the host ID compatible with already installed desktop versions.
    const channel = chrome.runtime.connectNative(
        "edu.memo.annotationcapture.mathacademy",
    );
    const opened = performance.now();
    port = channel;
    channel.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (port === channel) {
            port = undefined;
            binding = undefined;
            bindingGeneration++;
            // A quiet, long-lived connection may never have received a request.
            if (performance.now() - opened >= probeInterval) reconnectAttempt = 0;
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
    if (reconnectTimer !== undefined) return;
    if (reconnectAttempt >= reconnectDelays.length) {
        // Let the next alarm or browser event probe once after the cooldown.
        // Only a stable port or a desktop request restores fast retries.
        nextProbe = performance.now() + probeInterval;
        return;
    }
    reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        connect().catch(scheduleReconnect);
    }, reconnectDelays[reconnectAttempt++]);
}

const wake = () => {
    if (!port && reconnectTimer === undefined && performance.now() >= nextProbe) {
        void connect().catch(scheduleReconnect);
    }
};
async function installKeyboard(tab) {
    const site = siteAdapter(tab?.url);
    if (!site || tab.id === undefined) return;
    await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        injectImmediately: true,
        world: "MAIN",
        func: site.question,
        args: [null, [], false, { keyboard: true }],
    });
}

const taskMatches = siteMatches.map(match => match.replace(/\*$/, "tasks/*"));
let focusModeRevision = 0;

async function installNextTopic(tab, documentId) {
    const site = siteAdapter(tab.url);
    if (!site?.nextTopic || tab.id === undefined) return;
    const revision = focusModeRevision;
    const { academyFocusMode } = await chrome.storage.local.get({ academyFocusMode: true });
    if (revision !== focusModeRevision) return;
    await chrome.scripting.executeScript({
        target: documentId ? { tabId: tab.id, documentIds: [documentId] } : { tabId: tab.id },
        injectImmediately: true,
        world: "MAIN",
        func: site.nextTopic,
        args: [academyFocusMode !== false, Boolean(documentId)],
    });
}

function installInOpenTabs(matches, install) {
    void chrome.tabs.query({ url: matches }).then(tabs => Promise.allSettled(
        tabs.map(tab => install(tab)),
    )).catch(() => {});
}

async function switchTopicTab(sender, brushUp) {
    const source = sender.tab;
    const from = new URL(sender.url);
    let path;
    if (brushUp) {
        const review = /^\/tasks\/\d+\/topics\/(\d+)\/review\/?$/.exec(from.pathname);
        if (!review) return false;
        path = "/topics/" + review[1];
        await chrome.storage.local.set({ academyLastTopic: from.pathname });
    } else {
        path = (await chrome.storage.local.get("academyLastTopic")).academyLastTopic;
        if (typeof path !== "string" || !/^\/tasks\/\d+\/topics\/\d+\/(?:lesson|listen|review)\/?$/.test(path)) return false;
    }
    const target = path.replace(/\/$/, "");
    const tabs = await chrome.tabs.query({ url: siteMatches });
    const matches = tabs.filter(tab => {
        if (tab.id === source.id || tab.incognito !== source.incognito) return false;
        const url = tab.pendingUrl || tab.url;
        return siteAdapter(url) && new URL(url).pathname.replace(/\/$/, "") === target;
    });
    const existing = matches.find(tab => tab.windowId === source.windowId) ?? matches[0];
    if (existing) {
        await chrome.tabs.update(existing.id, { active: true });
        if (existing.windowId !== source.windowId) {
            await chrome.windows.update(existing.windowId, { focused: true });
        }
    } else {
        await chrome.tabs.create({
            windowId: source.windowId, active: true, url: from.origin + path,
        });
    }
    return true;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.frameId !== 0 || !sender.documentId || !sender.tab || !siteAdapter(sender.url)) return;
    if (message === "academy-return-topic" || message === "academy-brush-up") {
        switchTopicTab(sender, message === "academy-brush-up").then(respond, () => respond(false));
        return true;
    }
    if (message === "academy-task-document") {
        void installNextTopic({ id: sender.tab.id, url: sender.url }, sender.documentId).catch(() => {});
    }
});
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.academyFocusMode) return;
    focusModeRevision++;
    installInOpenTabs(taskMatches, installNextTopic);
});
chrome.tabs.onActivated.addListener(wake);
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    if (change.url || change.status === "complete") {
        wake();
        void installKeyboard(tab).catch(() => {});
    }
});
chrome.windows.onFocusChanged.addListener((id) => {
    focusRevision++;
    if (id === chrome.windows.WINDOW_ID_NONE) {
        if (focusedWindow !== undefined)
            lastBlur = { id: focusedWindow, at: Date.now() };
        focusedWindow = undefined;
    } else {
        focusedWindow = id;
        lastBlur = undefined;
        wake();
    }
});
chrome.alarms.onAlarm.addListener(wake);
function installOpenTabFeatures() {
    chrome.alarms.create("reconnect", { periodInMinutes: 1 });
    installInOpenTabs(siteMatches, installKeyboard);
    installInOpenTabs(taskMatches, installNextTopic);
    const xp = chrome.runtime.getManifest().content_scripts.find(script =>
        script.js.includes("math-academy/daily-xp.js"));
    installInOpenTabs(xp.matches, tab => chrome.scripting.executeScript({
        target: { tabId: tab.id }, files: xp.js,
    }));
    wake();
}
chrome.runtime.onInstalled.addListener(installOpenTabFeatures);
chrome.runtime.onStartup.addListener(installOpenTabFeatures);
void browserWindow().catch(() => {});
wake();
