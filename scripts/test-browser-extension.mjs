import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { academyQuestion } from "../browser/math-academy/question.mjs";
import { siteAdapter, siteMatches } from "../browser/sites.mjs";

const manifest = JSON.parse(
    readFileSync(new URL("../browser/manifest.json", import.meta.url)),
);

test("the site registry uses exactly the hosts granted by the shared manifest", () => {
    assert.deepEqual(siteMatches.toSorted(), manifest.host_permissions.toSorted());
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
    t.mock.method(globalThis, "setTimeout", (fn, ms) => {
        retries.push({ fn, ms });
        return retries.length;
    });
    const chrome = {
        tabs: {
            async query() { return [{ id: 1, windowId: 1, url: "https://www.mathacademy.com/tasks/fixture" }]; },
            async getZoom() { return 1; },
            onActivated: event(),
            onUpdated: event(),
        },
        windows: {
            async get() { return { focused: true }; },
            onFocusChanged: event(),
        },
        scripting: {
            executeScript() { return new Promise(resolve => executions.push(resolve)); },
        },
        alarms: { onAlarm: event() },
        runtime: {
            onInstalled: event(),
            onStartup: event(),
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
        assert.equal(channels.length, 1);
        await channels[0].onDisconnect.emit();
        assert.equal(retries[0].ms, 350);
        retries.shift().fn();
        await setImmediate();
        assert.equal(channels.length, 2);
        const bind = id => channels[1].onMessage.emit({ action: "bind", id });
        const snapshot = { context: { question: "Fixture", fields: [] } };
        const older = bind("older");
        await setImmediate();
        const newer = bind("newer");
        await setImmediate();
        executions[1]([{ documentId: "new", result: { snapshot } }]);
        await newer;
        executions[0]([{ documentId: "old", result: { snapshot } }]);
        await older;
        const [latest, stale] = channels[1].messages;
        assert.ok(latest.result.token);
        assert.match(stale.error, /批注请求已切换/);
        const filled = channels[1].onMessage.emit({
            action: "fill", id: "fill", token: latest.result.token, answers: [],
        });
        await setImmediate();
        executions[2]([{ result: { filled: 2 } }]);
        await filled;
        assert.deepEqual(channels[1].messages.at(-1), { id: "fill", result: { filled: 2 } });
    } finally {
        delete globalThis.chrome;
    }
});
