// Install the candidate first. Only the debug application's local WebView and this new synthetic archive are inspected.
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
const app = "edu.memo.annotationcapture.debug";
const serial = process.argv[2];
if (!serial) throw Error("Select the test device serial");
const adb = (...args) =>
    execFileSync(process.env.ADB || "adb", ["-s", serial, ...args], {
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
    }).trim();
const shell = (...args) => adb("shell", ...args);
const priv = (...args) => shell("run-as", app, ...args);
const start = shell(
    "am",
    "start",
    "-W",
    "-n",
    app + "/edu.memo.annotationcapture.HomeActivity",
);
assert.match(start, /Status: ok/);
const pid = shell("pidof", app).split(" ")[0];
assert.match(pid, /^\d+$/);
const port = adb(
    "forward",
    "tcp:0",
    "localabstract:webview_devtools_remote_" + pid,
);
const base = "http://127.0.0.1:" + port;
let current;
async function until(fn, description, timeout = 15000) {
    const start = Date.now();
    let last;
    while (Date.now() - start < timeout) {
        try {
            const value = await fn();
            if (value) return value;
        } catch (error) {
            last = error;
        }
        await sleep(200);
    }
    throw Error(description + (last ? ": " + last.message : ""));
}
async function page(pathname) {
    const target = await until(
        async () =>
            (await (await fetch(base + "/json/list")).json()).find((t) =>
                t.url.startsWith(
                    "https://appassets.androidplatform.net/" + pathname,
                ),
            ),
        "未找到测试版页面 " + pathname,
    );
    current?.close();
    const ws = (current = new WebSocket(target.webSocketDebuggerUrl));
    await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = reject;
    });
    const pending = new Map();
    let next = 0;
    ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        const task = pending.get(msg.id);
        if (task) {
            pending.delete(msg.id);
            task(msg);
        }
    };
    return async (expression) => {
        const id = ++next;
        const result = await new Promise((resolve) => {
            pending.set(id, resolve);
            ws.send(
                JSON.stringify({
                    id,
                    method: "Runtime.evaluate",
                    params: {
                        expression,
                        returnByValue: true,
                        awaitPromise: true,
                    },
                }),
            );
        });
        if (result.error) throw Error(result.error.message);
        const error = result.result.exceptionDetails;
        if (error) throw Error(error.exception?.description || error.text);
        return result.result.result.value;
    };
}
function archives() {
    const value = priv(
        "sh",
        "-c",
        "'if test -d files/Archive; then find files/Archive -name capture.json; fi'",
    );
    return new Set(
        value
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean),
    );
}
try {
    const before = archives();
    const home = await page("home.html");
    await until(
        () => home("document.getElementById('version')?.textContent"),
        "首页未显示产品版本",
    );
    await home("document.querySelector('[data-action=blank]').click()");
    const editor = await page("capture.html");
    await until(
        () => editor("document.body.dataset.acReady==='true'"),
        "截图编辑器未就绪",
    );
    const size = await editor(
        "({width:document.documentElement.clientWidth,height:document.documentElement.clientHeight,scale:devicePixelRatio})",
    );
    const x = Math.round(size.width * 0.47 * size.scale),
        y = Math.round(size.height * 0.48 * size.scale);
    shell(
        "input",
        "swipe",
        String(x),
        String(y),
        String(x + 90),
        String(y + 70),
        "260",
    );
    await sleep(350);
    await editor("document.getElementById('ac-finish').click()");
    const record = await until(
        () => [...archives()].find((f) => !before.has(f)),
        "未生成新的测试归档",
    );
    assert.match(
        record,
        /^files\/Archive\/\d{4}-\d\d-\d\d\/[a-f0-9-]{36}\/capture\.json$/,
    );
    const folder = record.slice(0, record.lastIndexOf("/"));
    const metadata = JSON.parse(priv("cat", record));
    const annotations = JSON.parse(priv("cat", folder + "/annotations.json"));
    assert.ok(
        annotations.canvas.objects.some((o) => /path/i.test(o.type)),
        "归档未包含测试触屏笔迹",
    );
    const digest = priv("sha256sum", folder + "/capture.png").split(/\s/)[0];
    assert.equal(digest, metadata.sha256);
    console.log(
        JSON.stringify({
            api: shell("getprop", "ro.build.version.sdk"),
            viewport: size,
            archiveRect: metadata.rect,
            ink: true,
            archiveHashVerified: true,
        }),
    );
} finally {
    current?.close();
    adb("forward", "--remove", "tcp:" + port);
}
