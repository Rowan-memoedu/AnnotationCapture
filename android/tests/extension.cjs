// Exercise the built service worker with the browser API and loopback peer under test control.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const bundle = readFileSync(
    path.join(process.argv[2], "chromium", "background.js"),
    "utf8",
);
const secret = crypto.randomBytes(24).toString("base64url");
const sign = (value) =>
    crypto.createHmac("sha256", secret).update(value).digest("base64");
const signal = () => ({
    addListener(fn) {
        this.emit = fn;
    },
});

function browserFixture() {
    const tab = {
        id: 1,
        windowId: 2,
        url: "https://mathacademy.com/test-fixture",
    };
    const fields = [
        { id: "s1", format: "text", current: "" },
        { id: "s2", format: "text", current: "" },
    ];
    const snapshot = {
        document: "fixture-document",
        step: "one",
        context: { question: "[[s1]] + [[s2]]", fields },
    };
    const readback = [
        { id: "s1", value: "2" },
        { id: "s2", value: "5" },
    ];
    let written = 0,
        documentId = "original",
        ws;
    const api = {
        tabs: {
            query: async () => [tab],
            captureVisibleTab: async () => "synthetic-frame",
            onUpdated: signal(),
            onActivated: signal(),
            onRemoved: signal(),
        },
        runtime: {
            id: "test-addon",
            getURL: (file) => "chrome-extension://test-addon/" + file,
            onMessage: signal(),
        },
        storage: { local: { get: async () => ({ pair: secret }) } },
        scripting: {
            executeScript: async ({ world, args }) => {
                if (world === "ISOLATED")
                    return [{ frameId: 0, result: documentId }];
                if (args?.[0]) {
                    written++;
                    return [{ frameId: 0, result: { filled: 2, readback } }];
                }
                return [{ frameId: 0, result: { snapshot } }];
            },
        },
    };
    class Socket {
        static OPEN = 1;
        static CLOSING = 2;
        readyState = 1;
        messages = [];
        constructor() {
            ws = this;
            queueMicrotask(() => this.onopen());
        }
        send(raw) {
            this.messages.push(JSON.parse(raw));
        }
        close() {
            this.readyState = 3;
            queueMicrotask(() => this.onclose());
        }
    }
    vm.runInNewContext(bundle, {
        chrome: api,
        crypto: crypto.webcrypto,
        TextEncoder,
        WebSocket: Socket,
        btoa,
        setTimeout,
        clearTimeout,
    });
    return {
        tab,
        api,
        readback,
        get writes() {
            return written;
        },
        get ws() {
            return ws;
        },
        replace() {
            documentId = "new-document";
        },
        select: () =>
            new Promise((resolve) =>
                api.runtime.onMessage.emit(
                    { kind: "select" },
                    {
                        id: "test-addon",
                        url: "chrome-extension://test-addon/popup.html",
                    },
                    resolve,
                ),
            ),
    };
}
async function bound(f) {
    assert.ok((await f.select()).ok);
    await sleep(2);
    const ws = f.ws,
        client = ws.messages[0].nonce,
        server = crypto.randomUUID();
    assert.deepEqual(
        ws.messages.map((m) => m.kind),
        ["hello"],
    );
    await ws.onmessage({
        data: JSON.stringify({
            kind: "challenge",
            nonce: server,
            proof: sign("host/" + client + "/" + server),
        }),
    });
    assert.equal(
        ws.messages.at(-1).proof,
        sign("browser/" + client + "/" + server),
    );
    await ws.onmessage({ data: '{"kind":"bind"}' });
    const target = ws.messages.at(-1);
    assert.equal(target.kind, "bound");
    assert.equal(target.png, "synthetic-frame");
    return target;
}
(async () => {
    const a = browserFixture(),
        target = await bound(a);
    const message = {
        kind: "fill",
        id: "one",
        token: target.token,
        answers: a.readback,
    };
    await a.ws.onmessage({ data: JSON.stringify(message) });
    assert.deepEqual(a.ws.messages.at(-1).result.readback, a.readback);
    assert.equal(a.writes, 1);
    a.replace();
    await a.ws.onmessage({ data: JSON.stringify(message) });
    assert.ok(a.ws.messages.at(-1).error);
    assert.equal(a.writes, 1);
    a.api.tabs.onRemoved.emit(1);
    const b = browserFixture();
    await b.select();
    await sleep(2);
    await b.ws.onmessage({
        data: '{"kind":"challenge","nonce":"invalid","proof":"invalid"}',
    });
    assert.deepEqual(
        b.ws.messages.map((m) => m.kind),
        ["hello"],
    );
    b.api.tabs.onRemoved.emit(1);
    console.log(
        "Paired extension binds a single tab, requires a host proof and rejects a replaced document",
    );
})().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
});
