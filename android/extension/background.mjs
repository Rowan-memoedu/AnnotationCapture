import { academyQuestion } from "../../browser/math-academy/question.mjs";

const api = globalThis.browser ?? chrome;
const site = /^https:\/\/(?:www\.)?mathacademy\.com\//;
let selected, socket, retry;
const lifetime = 120000;
const nonce = () => crypto.randomUUID();

async function active() {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (!tab || !site.test(tab.url || ""))
        throw Error("请先打开 Math Academy 的 Lesson 或 Review 原题");
    return tab;
}
async function run(tabId, world, func, args = []) {
    const [frame] = await api.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        world,
        func,
        args,
    });
    if (!frame || frame.frameId !== 0 || frame.error)
        throw Error("浏览器没有提供原题控件");
    return frame.result;
}
function documentIdentity() {
    return (globalThis.__annotationDocumentId ||= crypto.randomUUID());
}
function clear() {
    clearTimeout(retry);
    selected = undefined;
    const old = socket;
    socket = undefined;
    if (old && old.readyState < WebSocket.CLOSING) old.close();
}
async function select() {
    clear();
    const { pair } = await api.storage.local.get("pair");
    if (!/^[A-Za-z0-9_-]{32}$/.test(pair || ""))
        throw Error("请先在安卓批注工具中复制配对码");
    const tab = await active();
    const documentId = await run(tab.id, "ISOLATED", documentIdentity);
    const before = await run(tab.id, "MAIN", academyQuestion, [
        null,
        [],
        false,
        true,
    ]);
    if (!before?.snapshot)
        throw Error(before?.error || "当前页没有可填写的原题");
    const png = await api.tabs.captureVisibleTab(tab.windowId, {
        format: "png",
    });
    const after = await run(tab.id, "MAIN", academyQuestion, [
        null,
        [],
        false,
        true,
    ]);
    if (
        (await active()).id !== tab.id ||
        (await run(tab.id, "ISOLATED", documentIdentity)) !== documentId ||
        JSON.stringify(after?.snapshot) !== JSON.stringify(before.snapshot)
    )
        throw Error("截图时原题已变化，请重新选择");
    selected = {
        tabId: tab.id,
        windowId: tab.windowId,
        documentId,
        snapshot: before.snapshot,
        context: before.fillContext || before.snapshot.context,
        fieldBoxes: before.fieldBoxes,
        token: nonce(),
        png,
        pair,
        expires: Date.now() + lifetime,
        bound: false,
    };
    connect(selected);
}
async function proof(key, message) {
    const encoder = new TextEncoder();
    const secret = await crypto.subtle.importKey(
        "raw",
        encoder.encode(key),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
    );
    return btoa(
        String.fromCharCode(
            ...new Uint8Array(
                await crypto.subtle.sign(
                    "HMAC",
                    secret,
                    encoder.encode(message),
                ),
            ),
        ),
    );
}
async function current(target) {
    const tab = await active();
    if (
        selected !== target ||
        tab.id !== target.tabId ||
        tab.windowId !== target.windowId ||
        (await run(tab.id, "ISOLATED", documentIdentity)) !== target.documentId
    )
        throw Error("原题标签页或文档已变化，请重新批注");
}
function connect(target) {
    if (selected !== target || target.bound || socket) return;
    if (Date.now() > target.expires) {
        clear();
        return;
    }
    const ws = new WebSocket("ws://127.0.0.1:43781/academy");
    const client = nonce();
    let verified = false,
        writing = false;
    socket = ws;
    ws.onopen = () => ws.send(JSON.stringify({ kind: "hello", nonce: client }));
    ws.onmessage = async ({ data }) => {
        if (
            ws !== socket ||
            target !== selected ||
            typeof data !== "string" ||
            data.length > 140000
        )
            return;
        let msg;
        try {
            msg = JSON.parse(data);
            if (
                msg.kind === "challenge" &&
                !verified &&
                msg.proof ===
                    (await proof(
                        target.pair,
                        "host/" + client + "/" + msg.nonce,
                    ))
            ) {
                verified = true;
                ws.send(
                    JSON.stringify({
                        kind: "pair",
                        nonce: client,
                        proof: await proof(
                            target.pair,
                            "browser/" + client + "/" + msg.nonce,
                        ),
                    }),
                );
            } else if (
                verified &&
                msg.kind === "bind" &&
                !target.bound &&
                Date.now() <= target.expires
            ) {
                await current(target);
                const live = await run(target.tabId, "MAIN", academyQuestion, [
                    null,
                    [],
                    false,
                    true,
                ]);
                if (
                    JSON.stringify(live?.snapshot) !==
                    JSON.stringify(target.snapshot)
                )
                    throw Error("原题或已有答案发生变化，请重新选择");
                target.bound = true;
                ws.send(
                    JSON.stringify({
                        kind: "bound",
                        token: target.token,
                        png: target.png,
                        context: target.context,
                        fieldBoxes: target.fieldBoxes,
                    }),
                );
                delete target.png;
            } else if (
                verified &&
                target.bound &&
                !writing &&
                msg.kind === "fill" &&
                msg.token === target.token
            ) {
                writing = true;
                try {
                    await current(target);
                    const result = await run(
                        target.tabId,
                        "MAIN",
                        academyQuestion,
                        [target.snapshot, msg.answers, true],
                    );
                    if (!result?.filled || !result.readback)
                        throw Error(result?.error || "网页没有回读答案");
                    ws.send(
                        JSON.stringify({ kind: "receipt", id: msg.id, result }),
                    );
                } finally {
                    writing = false;
                }
            } else ws.close();
        } catch (error) {
            if (ws.readyState === WebSocket.OPEN)
                ws.send(
                    JSON.stringify({
                        kind: msg?.kind === "fill" ? "receipt" : "error",
                        id: msg?.id,
                        error: String(error.message).slice(0, 250),
                    }),
                );
        }
    };
    ws.onclose = () => {
        if (ws !== socket) return;
        socket = undefined;
        if (target.bound) clear();
        else retry = setTimeout(() => connect(target), 1000);
    };
}
api.runtime.onMessage.addListener((msg, sender, reply) => {
    if (
        sender.id !== api.runtime.id ||
        sender.url !== api.runtime.getURL("popup.html") ||
        msg?.kind !== "select"
    )
        return false;
    select().then(
        () => reply({ ok: true }),
        (error) => reply({ error: error.message }),
    );
    return true;
});
api.tabs.onActivated.addListener(({ tabId }) => {
    if (selected && selected.tabId !== tabId) clear();
});
api.tabs.onUpdated.addListener((id, change) => {
    if (selected?.tabId === id && (change.status === "loading" || change.url))
        clear();
});
api.tabs.onRemoved.addListener((id) => {
    if (selected?.tabId === id) clear();
});
