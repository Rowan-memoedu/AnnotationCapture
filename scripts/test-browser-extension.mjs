import { graspRoot, openPageAnnotation } from "../browser/grasp-annotation.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { academyQuestion } from "../browser/math-academy/question.mjs";
import { siteAdapter, siteMatches } from "../browser/sites.mjs";
import { fingerprint, mergeDraft, privateDraft } from "../browser/board-store.mjs";
import { activateBoard, documentAddress } from "../browser/whiteboard-worker.mjs";

const manifest = JSON.parse(
    readFileSync(new URL("../browser/manifest.json", import.meta.url)),
);

test("empty fragments preserve document identity without loosening meaningful routes", () => {
    const page="https://www.mathacademy.com/tasks/1/diagnostics/2/analysis";
    assert.equal(documentAddress(page+"#"),page);
    assert.equal(documentAddress(page),page);
    assert.notEqual(documentAddress(page+"#question"),documentAddress(page));
    assert.equal(documentAddress(page+"#question#"),page+"#question#");
    assert.notEqual(documentAddress(page+"?attempt=2#"),documentAddress(page));
    assert.equal(documentAddress(undefined),undefined);
});

test("native shortcut dispatch rejects a stale or background document before opening", async () => {
    const symbol=Symbol.for("annotation.whiteboard.host");
    const address="https://example.test/#question";
    let opened=0;
    globalThis.location={href:address};
    globalThis.document={hidden:false,hasFocus:()=>true};
    globalThis[symbol]=Promise.resolve({open:async()=>{opened++;},report:()=>{}});
    try {
        assert.equal(await activateBoard("page",address,Date.now()-1),false);
        assert.equal(await activateBoard("page",address+"#",Date.now()+1000),false);
        document.hidden=true;
        assert.equal(await activateBoard("page",address,Date.now()+1000),false);
        document.hidden=false;
        document.hasFocus=()=>false;
        assert.equal(await activateBoard("page",address,Date.now()+1000),false);
        assert.equal(opened,0);
        document.hasFocus=()=>true;
        assert.equal(await activateBoard("page",address,Date.now()+1000),true);
        assert.equal(opened,1);
        const host=await globalThis[symbol];
        host.shortcut=()=>true;
        document.hasFocus=()=>false;
        assert.equal(await activateBoard("paper",address,Date.now()+1000),true);
        assert.equal(opened,1,"an existing whiteboard acknowledges without waiting for draft restoration");
    } finally {
        delete globalThis[symbol];delete globalThis.location;delete globalThis.document;
    }
});

test("revision guarded local autosave never overwrites a newer tab or an unknown scene", () => {
    const first = mergeDraft(undefined,{expected:0, keys:["a"],added:[{key:"a",item:{kind:"pen"}}]});
    assert.throws(()=>mergeDraft(first,{expected:0,keys:[],added:[]}),/标签页/);
    assert.throws(()=>mergeDraft({...first,version:2},{expected:1,keys:[],added:[]}),/新版/);
    assert.throws(()=>mergeDraft(first,{expected:1,keys:["b"],added:[]}),/不一致/);
    const second=mergeDraft(first,{expected:1,keys:["b","a"],added:[{key:"b",item:{kind:"text"}}]});
    assert.deepEqual(second.objects.map(row=>row.item.kind),["text","pen"]);
    assert.equal(mergeDraft(second,{expected:2,keys:[],added:[]}).objects.length,0);
});

test("Academy draft preserves personal ink and positioning without raw question anchors", async () => {
    const quote = "SYNTHETIC_QUESTION_42";
    const original = mergeDraft(undefined,{expected:0,keys:["a"],added:[{key:"a",item:{kind:"pen"},anchor:{scale:2,x:3,y:4,block:{tag:"P",id:"step-q42",quote,staticQuote:quote,x:12,y:15,zoom:1}}}]});
    const stored = await privateDraft(original);
    assert.deepEqual(stored.objects[0].item, original.objects[0].item);
    assert.equal(stored.objects[0].anchor.block.quoteHash,await fingerprint(quote));
    assert.equal(stored.objects[0].anchor.block.idHash,await fingerprint("step-q42"));
    assert.equal(stored.objects[0].anchor.block.x,12);
    assert.ok(!JSON.stringify(stored).includes(quote));
    assert.ok(!JSON.stringify(stored).includes("step-q42"));
    assert.equal(original.objects[0].anchor.block.quote,quote);
    assert.deepEqual(await privateDraft(stored),stored);
});

test("the site registry uses exactly the hosts granted by the shared manifest", () => {
    assert.deepEqual([...siteMatches, graspRoot + "*", "https://124.221.144.155/*"].toSorted(), manifest.host_permissions.toSorted());
    assert.deepEqual(manifest.content_scripts[0].matches.toSorted(),
        siteMatches.flatMap(match => [match.replace(/\*$/, "tasks/*"), match.replace(/\*$/, "learn*")]).toSorted());
    for (const url of [
        "https://mathacademy.com/tasks/fixture",
        "https://www.mathacademy.com/tasks/fixture",
    ]) {
        assert.equal(siteAdapter(url).id, "math-academy");
        assert.equal(siteAdapter(url).question, academyQuestion);
    }
    for (const url of [
        undefined,
        "http://www.mathacademy.com/tasks/fixture",
        "https://mathacademy.com.example.org/tasks/fixture",
        "https://example.org/?next=https://mathacademy.com",
    ]) {
        assert.equal(siteAdapter(url), undefined);
    }
});

test("Chrome and Edge retain the extension ID allowed by the native host", () => {
    const id = createHash("sha256")
        .update(Buffer.from(manifest.key, "base64"))
        .digest("hex")
        .slice(0, 32)
        .replace(/[0-9a-f]/g, (digit) => "abcdefghijklmnop"[parseInt(digit, 16)]);
    assert.equal(id, "gdejildelbenfhefjohighebigmnmame");
});

test("the worker reconnects after the native host closes and keeps only the latest binding", async (t) => {
    function event() {
        const listeners = [];
        return {
            addListener(fn) { listeners.push(fn); },
            emit(...args) { return Promise.all(listeners.map(fn => fn(...args))); },
        };
    }
    const channels = [];
    const executions = [];
    const retries = [];
    let url = "https://example.org/";
    let focused = true;
    let shortcutMode;
    let openBoardAcknowledges=false;
    t.mock.method(globalThis, "setTimeout", (fn, ms) => {
        retries.push({ fn, ms });
        return retries.length;
    });
    const chrome = {
        tabs: {
            async query() { return [{ id: 1, active: true, windowId: 1, url }]; },
            async sendMessage(id,message,options) {
                if(id===1 && message.board==="shortcut") {
                    assert.deepEqual(options,{frameId:0});
                    return openBoardAcknowledges;
                }
                return false;
            },
            async getZoom() { return 1; },
            onActivated: event(),
            onUpdated: event(),
        },
        windows: {
            WINDOW_ID_NONE: -1,
            async getLastFocused() {
                return {
                    id: 1, focused, left: 0, top: 0, width: 1024, height: 768,
                };
            },
            onFocusChanged: event(),
        },
        scripting: {
            executeScript(details) {
                return new Promise(resolve => executions.push({ resolve, details }));
            },
        },
        alarms: { onAlarm: event() },
        storage: { local: { async get(defaults) {
            return defaults && Object.hasOwn(defaults,"whiteboardShortcutMode") && shortcutMode!==undefined
                ? {...defaults,whiteboardShortcutMode:shortcutMode} : defaults;
        } }, onChanged: event() },
        runtime: {
            onInstalled: event(),
            onStartup: event(),
            onMessage: event(),
            connectNative() {
                const channel = {
                    onDisconnect: event(),
                    onMessage: event(),
                    messages: [],
                    postMessage(message) { this.messages.push(message); },
                };
                channels.push(channel);
                return channel;
            },
        },
    };
    globalThis.chrome = chrome;
    try {
        await import("../browser/background.mjs");
        await setImmediate();
        // A non-question tab at startup must not prevent the native connection.
        assert.equal(channels.length, 1);
        await channels[0].onDisconnect.emit();
        assert.equal(retries[0].ms, 350);
        retries.shift().fn();
        await setImmediate();
        assert.equal(channels.length, 2);
        url = "https://www.mathacademy.com/tasks/fixture";
        const bind = (id, capturedAt) => channels[1].onMessage.emit({
            action: "bind", id, capturedAt, point: { x: 200, y: 300 },
        });
        const snapshot = { context: { question: "Fixture", fields: [] } };
        const older = bind("older");
        await setImmediate();
        const newer = bind("newer");
        await setImmediate();
        executions[1].resolve([{ documentId: "new", result: { snapshot } }]);
        await newer;
        executions[0].resolve([{ documentId: "old", result: { snapshot } }]);
        await older;
        const [latest, stale] = channels[1].messages;
        assert.ok(latest.result.token);
        assert.match(stale.error, /批注请求已切换/);
        const filled = channels[1].onMessage.emit({
            action: "fill", id: "fill", token: latest.result.token, answers: [],
        });
        await setImmediate();
        assert.deepEqual(executions[2].details.target, { tabId: 1, documentIds: ["new"] });
        executions[2].resolve([{ result: { filled: 2 } }]);
        await filled;
        assert.deepEqual(channels[1].messages.at(-1), { id: "fill", result: { filled: 2 } });

        const until = Date.now() + 10000;
        const annotate = () => channels[1].onMessage.emit({ action: "annotatePage", id: "page", until });
        const questionUrl = url;
        for (url of [undefined, "chrome://settings/"]) {
            await annotate();
            assert.equal(channels[1].messages.at(-1).result, false);
        }
        // General pages and MA now share the native Alt+W route. Injection
        // failure (restricted page or missing site permission) falls back.
        for (url of [questionUrl,"https://memoedu.github.io/other/","https://example.test/"]) {
            shortcutMode=url===questionUrl?undefined:url.startsWith("https://memoedu.github.io/")?"invalid":"paper";
            const request=annotate();
            await setImmediate();
            const inject=executions.pop();
            assert.deepEqual(inject.details,{target:{tabId:1},files:["host.js"]});
            inject.resolve([{documentId:"board-document"}]);
            await setImmediate();
            const activate=executions.pop();
            assert.deepEqual(activate.details.target,{tabId:1,documentIds:["board-document"]});
            assert.deepEqual(activate.details.args,[shortcutMode==="paper"?"paper":"page",url,until]);
            activate.resolve([{result:url===questionUrl}]);
            await request;
            assert.equal(channels[1].messages.at(-1).result,url===questionUrl);
        }
        shortcutMode="paper";
        url = graspRoot + "pwa-free-study/#/";
        const opening = annotate();
        await setImmediate();
        const request = executions.pop();
        assert.deepEqual(request.details, {
            target: { tabId: 1 }, injectImmediately: true, world: "ISOLATED",
            func: openPageAnnotation, args: [graspRoot, until],
        });
        request.resolve([{ result: true }]);
        await opening;
        assert.equal(channels[1].messages.at(-1).result, true);
        url=questionUrl;
        openBoardAcknowledges=true;
        const before=executions.length;
        await annotate();
        assert.equal(channels[1].messages.at(-1).result,true);
        assert.equal(executions.length,before,"the native shortcut acknowledges an active board before injection");
        openBoardAcknowledges=false;
        focused = false;
        await annotate();
        assert.equal(channels[1].messages.at(-1).result, false);
        assert.equal(executions.length, 3);
        url = questionUrl;
        const capturedAt = Date.now();
        focused = false;
        await chrome.windows.onFocusChanged.emit(chrome.windows.WINDOW_ID_NONE);
        const loading = bind("loading", capturedAt);
        await setImmediate();
        assert.equal(executions[3].details.injectImmediately, true);
        executions[3].resolve([{ documentId: "loading-document", result: { loading: true } }]);
        await setImmediate();
        const retry = retries.shift();
        assert.equal(retry.ms, 80);
        retry.fn();
        await setImmediate();
        assert.deepEqual(executions[4].details.target, { tabId: 1, documentIds: ["loading-document"] });
        executions[4].resolve([{ documentId: "loading-document", result: { snapshot } }]);
        await loading;
        assert.ok(channels[1].messages.at(-1).result.token);

        await bind("already-background", Date.now() + 1);
        assert.match(channels[1].messages.at(-1).error, /原题置于当前屏幕/);
        assert.equal(executions.length, 5);

        focused = true;
        url = "https://mathacademy.com/tasks/8/multisteps/3";
        const send = async message => {
            await channels[1].onMessage.emit({ id: "capture", ...message });
            return channels[1].messages.at(-1);
        };
        const ack = await send({ action: "bind", deferred: true });
        const { token, studying } = ack.result;
        assert.equal(studying, true);
        const ready = send({ action: "question", token });
        executions[5].resolve([{ documentId: "original", result: { snapshot } }]);
        assert.deepEqual((await ready).result.context, snapshot.context);
        const fillRequest = { action: "fill", token, operation: "once", answers: [] };
        const writing = send(fillRequest);
        await setImmediate();
        const receipt = send({ ...fillRequest, action: "receipt" });
        assert.deepEqual(executions[6].details.target.documentIds, ["original"]);
        executions[6].resolve([{ result: { filled: 1 } }]);
        assert.deepEqual(await writing, await receipt);
        assert.deepEqual(await send(fillRequest), await writing);
        assert.equal(executions.length, 7);
        url = url.replace("steps/3", "steps/4");
        assert.match((await send(fillRequest)).error, /已切换/);
        assert.equal(executions.length, 7);

        // A stopped desktop app must not start another burst on every page load.
        let now = performance.now();
        t.mock.method(performance, "now", () => now);
        for (const ms of [350, 1000, 3000, 8000]) {
            await channels.at(-1).onDisconnect.emit();
            await chrome.tabs.onActivated.emit({ tabId: 1 });
            assert.equal(retries.length, 1);
            const attempt = retries.shift();
            assert.equal(attempt.ms, ms);
            now += ms;
            attempt.fn();
            await setImmediate();
        }
        await channels.at(-1).onDisconnect.emit();
        const exhausted = channels.length;
        for (let i = 0; i < 12; i++) {
            await chrome.tabs.onUpdated.emit(i, { status: "complete" }, { id: i, url: "https://example.org/" });
            await chrome.windows.onFocusChanged.emit(1);
        }
        assert.equal(channels.length, exhausted);
        assert.equal(retries.length, 0);
        now += 60000;
        await chrome.alarms.onAlarm.emit({ name: "reconnect" });
        assert.equal(channels.length, exhausted + 1);
        await channels.at(-1).onDisconnect.emit();
        assert.equal(retries.length, 0, "A failed probe should not spawn another burst");
        now += 60000;
        await chrome.tabs.onActivated.emit({ tabId: 1 });
        assert.equal(channels.length, exhausted + 2);
        now += 60000;
        await channels.at(-1).onDisconnect.emit();
        assert.equal(retries.shift().ms, 350, "An idle stable connection restores the fast retry budget");
    } finally {
        delete globalThis.chrome;
    }
});

test("only the focused, visible GraspMemoEdu page may accept a live request", async () => {
    assert.equal(graspRoot, "https://memoedu.github.io/GraspMemoEdu-Pages/");
    globalThis.location = { href: graspRoot + "#/subjects" };
    globalThis.window = new EventTarget();
    globalThis.document = { visibilityState: "visible", hasFocus: () => true };
    try {
        let calls = 0;
        const request = (until = Date.now() + 10000) => openPageAnnotation(graspRoot, until);
        assert.equal(request(), false);
        window.addEventListener("graspmemoedu:annotate-page", event => { calls++; event.preventDefault(); });
        assert.equal(request(), true);
        assert.equal(request(1), false);
        document.visibilityState = "hidden";
        assert.equal(request(), false);
        document.visibilityState = "visible";
        document.hasFocus = () => false;
        assert.equal(request(), false);
        document.hasFocus = () => true;
        location.href = "https://memoedu.github.io/other/";
        assert.equal(request(), false);
        assert.equal(calls, 1);
    } finally {
        delete globalThis.location;
        delete globalThis.window;
        delete globalThis.document;
    }
});
