import { graspRoot, openPageAnnotation } from "./grasp-annotation.js";
import { siteAdapter, siteMatches } from "./sites.mjs";
import "./math-academy/task-path.js";
import { installWhiteboard, openBoard, restoreAcademyDock } from "./whiteboard-worker.mjs";
import { getShortcutMode } from "./shortcut-mode.mjs";
import { desktopSync } from "./board-account.mjs";

let port;
export function startWhiteboard(personalRecognize, encryptDiagnostic) {
    if (chrome.action) installWhiteboard(writeQuestion, () => port, personalRecognize, encryptDiagnostic);
}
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
    let step;
    for (const delay of [0, 80, 160, 320, 480, 720, 960]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        if (!stillCurrent()) throw Error("批注请求已切换，请重新进入批注");
        [frame] = await chrome.scripting.executeScript({
            target: frame?.documentId
                ? { tabId: tab.id, documentIds: [frame.documentId] }
                : { tabId: tab.id },
            injectImmediately: true,
            world: "MAIN",
            func: site.question,
            args: [null, [], false, { partial, dropdown, path: new URL(tab.url).pathname }],
        });
        const observed = frame?.result?.snapshot?.step ?? frame?.result?.step;
        if (step && observed && step !== observed) throw Error("加载期间已换题，请重新进入批注");
        step ??= observed;
        if (!frame?.result?.loading) break;
    }
    return frame;
}

async function prepareQuestion(current, win, tab, site, stillCurrent) {
    const { partial, dropdown } = current;
    const [frame, zoom] = await Promise.all([
        readQuestion(tab, site, partial, dropdown, stillCurrent),
        chrome.tabs.getZoom(tab.id),
    ]);
    if (!stillCurrent())
        throw Error("批注请求已切换，请重新进入批注");
    if (!frame?.documentId || !frame?.result?.snapshot)
        throw Error(frame?.result?.error || "当前题目未提供可填写的控件");
    current.documentId = frame.documentId;
    current.snapshot = frame.result.snapshot;
    const {viewport, fieldBoxes} = frame.result;
    const inset = viewport ? Math.max(0, (win.width - viewport.width * zoom) / 2) : 0;
    return {
        token: current.token,
        siteId: current.siteId,
        partial,
        context: frame.result.fillContext ?? current.snapshot.context,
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

async function execute(channel, message) {
    if (message.action === "whiteboardState" && channel === port)
        return desktopSync(message);
    if (message.action === "question" || message.action === "receipt") {
        const current = binding;
        if (!current || message.token !== current.token) throw Error("原题绑定已改变，请重新进入批注");
        if (message.action === "question") return current.ready;
        if (!message.operation || message.operation !== current.operation)
            throw Error("未找到本次填写回执，请核对原题");
        return current.receipt;
    }
    if (message.action === "annotatePage") {
        const win = await chrome.windows.getLastFocused();
        if (!win.focused) return false;
        const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
        if (!tab?.url || port !== channel || !Number.isFinite(message.until) || Date.now() >= message.until) return false;
        if (!tab.url.startsWith(graspRoot)) {
            const mode=await getShortcutMode();
            if(port!==channel) return false;
            return openBoard(tab, mode, message.until);
        }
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
        if (!stillCurrent()) throw Error("批注请求已切换，请重新进入批注");
        const current = binding = {
            token: crypto.randomUUID(), tabId: tab.id, windowId: tab.windowId,
            siteId: site.id, path: new URL(tab.url).pathname, partial, dropdown,
        };
        // Start the one immutable snapshot immediately. A slow page must not
        // keep the native host waiting for its capture acknowledgement.
        current.ready = prepareQuestion(current, win, tab, site, stillCurrent);
        if (!message.deferred) return current.ready;
        void current.ready.catch(() => {});
        return {
            token: current.token, siteId: current.siteId, deferred: true,
            studying: site.id === "math-academy" && academyTaskPath(current.path),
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
        site.id !== current.siteId ||
        new URL(tab.url).pathname !== current.path ||
        !current.snapshot || !current.documentId
    )
        throw Error("题目或标签页已切换，请重新进入批注");
    if (current.receipt && current.operation === message.operation && message.operation)
        return current.receipt;
    if (current.writing) throw Error("正在填写这道题");
    current.operation = message.operation;
    current.writing = true;
    current.receipt = writeQuestion(current, site, message).finally(() => { current.writing = false; });
    return current.receipt;
}

async function writeQuestion(current, site, message) {
    const target = { tabId: current.tabId, documentIds: [current.documentId] };
    const [frame] = await chrome.scripting.executeScript({
        target,
        injectImmediately: true,
        world: "MAIN",
        func: site.question,
        args: [
            current.snapshot,
            message.answers,
            message.detailed === true,
            { partial: current.partial, dropdown: current.dropdown, overwriteIds: message.overwriteIds,
                path: current.path, until: message.until },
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

const nextTopicMatches = siteMatches.flatMap(match =>
    [match.replace(/\*$/, "tasks/*"), match.replace(/\*$/, "learn*")]);
let focusModeRevision = 0;

async function installNextTopic(tab, documentId) {
    const site = siteAdapter(tab.url);
    if (!site?.nextTopic || tab.id === undefined) return false;
    const revision = focusModeRevision;
    const { academyFocusMode } = await chrome.storage.local.get({ academyFocusMode: true });
    if (revision !== focusModeRevision) return false;
    await chrome.scripting.executeScript({
        target: documentId ? { tabId: tab.id, documentIds: [documentId] } : { tabId: tab.id },
        injectImmediately: true,
        world: "MAIN",
        func: site.nextTopic,
        args: [academyFocusMode !== false, Boolean(documentId)],
    });
    return true;
}

function installInOpenTabs(matches, install) {
    void chrome.tabs.query({ url: matches }).then(tabs => Promise.allSettled(
        tabs.map(tab => install(tab)),
    )).catch(() => {});
}

const taskKey = tab => tab.incognito ? "academyPrivateTopic" : "academyLastTopic";
const originKey = tab => taskKey(tab) + "." + tab.id;
const taskStorage = tab => tab.incognito ? chrome.storage.session : chrome.storage.local;
// Both tab navigation and the sign-out document can report the same transition.
// A new document can ask for its return action before storage has committed.
const clearingTasks = new Map();
async function rememberTask(sender) {
    const path = new URL(sender.url).pathname;
    if (!academyTaskPath(path)) return;
    const key = taskKey(sender.tab);
    if (clearingTasks.has(key)) await clearingTasks.get(key);
    await Promise.all([
        taskStorage(sender.tab).set({ [key]: path }),
        chrome.storage.session.set({ [key + ".source"]: { id: sender.tab.id, path } }),
    ]);
}

function clearTasks(tab) {
    const key = taskKey(tab);
    if (clearingTasks.has(key)) return clearingTasks.get(key);
    const done = Promise.all([
        taskStorage(tab).remove(tab.incognito ? key : [key, "academyDailyXP"]),
        chrome.storage.session.get(null).then(entries =>
            chrome.storage.session.remove(Object.keys(entries).filter(id => id.startsWith(key + ".")))),
    ]).finally(() => clearingTasks.delete(key));
    clearingTasks.set(key, done);
    return done;
}

async function lastTask(tab) {
    const key = taskKey(tab);
    if (clearingTasks.has(key)) return null;
    const path = (await taskStorage(tab).get(key))[key];
    return !clearingTasks.has(key) && academyTaskPath(path) ? path : null;
}

async function switchTopicTab(sender, brushUp) {
    const source = sender.tab;
    const from = new URL(sender.url);
    let path;
    if (brushUp) {
        const review = /^\/tasks\/\d+\/topics\/(\d+)\/review\/?$/.exec(from.pathname);
        if (!review) return false;
        path = "/topics/" + review[1];
        await rememberTask(sender);
    } else {
        path = await lastTask(source);
        if (!path) return false;
    }
    const tabs = await chrome.tabs.query({ url: siteMatches });
    if (!brushUp) {
        // Follow the originating tab across Next Topic, including a navigation
        // still pending at the time the user switches to the reference page.
        const key = originKey(source);
        const recentKey = taskKey(source) + ".source";
        const records = await chrome.storage.session.get([key, recentKey]);
        const saved = records[key];
        const recent = records[recentKey];
        const sourceId = saved?.id ?? source.openerTabId ?? (recent?.path === path ? recent.id : undefined);
        const origin = tabs.find(tab => tab.id === sourceId &&
            tab.id !== source.id && tab.incognito === source.incognito);
        const url = origin?.pendingUrl || origin?.url;
        if (siteAdapter(url) && academyTaskPath(new URL(url).pathname)) {
            await activate(origin, source);
            return true;
        }
        if (academyTaskPath(saved?.path)) path = saved.path;
    }
    const target = path.replace(/\/$/, "");
    const matches = tabs.filter(tab => {
        if (tab.id === source.id || tab.incognito !== source.incognito) return false;
        const url = tab.pendingUrl || tab.url;
        return siteAdapter(url) && new URL(url).pathname.replace(/\/$/, "") === target;
    });
    const existing = matches.find(tab => tab.windowId === source.windowId) ?? matches[0];
    const targetTab = existing ?? await chrome.tabs.create({
        windowId: source.windowId, active: true, url: from.origin + path,
        ...(brushUp ? { openerTabId: source.id } : {}),
    });
    if (brushUp) {
        await chrome.storage.session.set({
            [originKey(targetTab)]: { id: source.id, path: from.pathname },
        });
    }
    if (existing) await activate(existing, source);
    return true;
}

async function activate(tab, source) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId !== source.windowId) await chrome.windows.update(tab.windowId, { focused: true });
}

chrome.tabs.onRemoved?.addListener(id => {
    void chrome.storage.session.remove(["academyLastTopic." + id, "academyPrivateTopic." + id]);
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.frameId !== 0 || !sender.documentId || !sender.tab || !siteAdapter(sender.url)) return;
    if (message === "academy-remember-task" || message === "academy-last-task" ||
        (message === "academy-clear-task" && /^\/(?:login|logout)\/?$/.test(new URL(sender.url).pathname))) {
        const request = message === "academy-remember-task" ? rememberTask(sender)
            : message === "academy-last-task" ? lastTask(sender.tab) : clearTasks(sender.tab);
        request.then(respond, () => respond(null));
        return true;
    }
    if (message === "academy-return-topic" || message === "academy-brush-up") {
        switchTopicTab(sender, message === "academy-brush-up").then(respond, () => respond(false));
        return true;
    }
    if (message === "academy-task-document") {
        if (sender.tab.active) void rememberTask(sender).catch(() => {});
        installNextTopic({ id: sender.tab.id, url: sender.url }, sender.documentId)
            .then(respond, () => respond(false));
        return true;
    }
});
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.academyFocusMode) return;
    focusModeRevision++;
    installInOpenTabs(nextTopicMatches, installNextTopic);
});
chrome.tabs.onActivated.addListener(wake);
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    if (change.url && siteAdapter(change.url)) {
        const path = new URL(change.url).pathname;
        if (academyTaskPath(path)) void chrome.storage.session.remove(originKey(tab));
        if (/^\/(?:login|logout)\/?$/.test(path)) void clearTasks(tab).catch(() => {});
    }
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
    installInOpenTabs(nextTopicMatches, installNextTopic);
    installInOpenTabs(siteMatches, restoreAcademyDock);
    wake();
}
chrome.runtime.onInstalled.addListener(installOpenTabFeatures);
chrome.runtime.onStartup.addListener(installOpenTabFeatures);
void browserWindow().catch(() => {});
wake();
