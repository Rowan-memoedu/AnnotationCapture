// Run against the Vite whiteboard output with Playwright's isolated headless Chromium.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

async function run(browser) {
    const root = path.resolve(process.argv[2]);
    const page = await browser.newPage({
        viewport: { width: 1150, height: 850 },
        permissions: ["clipboard-read", "clipboard-write"],
    });
    await page.route("https://board.test/**", (route) => {
        const file = new URL(route.request().url()).pathname;
        if (file === "/")
            return route.fulfill({
                contentType: "text/html",
                body: '<iframe sandbox="allow-scripts" width="1050" height="800" src="/whiteboard.html"></iframe>',
            });
        if (!/^\/(whiteboard.html|assets\/[\w.-]+)$/.test(file))
            return route.abort();
        return route.fulfill({ path: path.join(root, file) });
    });
    await page.goto("https://board.test/");
    const frame = page.frames()[1];
    const board = frame.locator("#board");
    await board.focus();
    await page.evaluate(
        () =>
            new Promise((resolve) => {
                const channel = new MessageChannel();
                const pending = new Map();
                let id = 0;
                window.call = (command, value) =>
                    new Promise((done, reject) => {
                        pending.set(++id, { done, reject });
                        channel.port1.postMessage({ id, command, value });
                    });
                channel.port1.onmessage = ({ data }) => {
                    if (data.ready) resolve();
                    if (data.id)
                        data.failed
                            ? pending.get(data.id).reject(Error("failed"))
                            : pending.get(data.id).done(data.result);
                };
                frames[0].postMessage(
                    { type: "annotation-whiteboard:v1" },
                    "*",
                    [channel.port2],
                );
            }),
    );
    const call = (command, value) =>
        page.evaluate(([cmd, arg]) => window.call(cmd, arg), [command, value]);
    const scene = async (count) => {
        for (let i = 0; i < 100; i++) {
            const { items } = await call("scene");
            if (items.length === count) return items;
            await page.waitForTimeout(20);
        }
        assert.fail("Expected " + count + " items");
    };
    const paste = async () => {
        await page.evaluate(async () => {
            const c = document.createElement("canvas");
            c.width = 280;
            c.height = 140;
            c.getContext("2d").fillRect(0, 0, c.width, c.height);
            const blob = await new Promise((resolve) => c.toBlob(resolve));
            await navigator.clipboard.write([
                new ClipboardItem({ "image/png": blob }),
            ]);
        });
        await page.keyboard.press("ControlOrMeta+v");
    };
    const box = await board.boundingBox();
    const scale = box.width / 1280;
    const move = (x, y) =>
        page.mouse.move(box.x + x * scale, box.y + y * scale);
    await move(120, 100);
    await paste();
    const [first] = await scene(1);
    assert.equal(first.kind, "image");
    assert.equal(first.width, 280);
    await move(210, 170);
    await page.mouse.down();
    await move(340, 270);
    await page.mouse.up();
    const [second] = await scene(1);
    assert.ok(second.x - first.x > 120);
    await move(second.x + 280 + 8 / scale, second.y + 140 + 8 / scale);
    await page.mouse.down();
    await move(second.x + 432, second.y + 216);
    await page.mouse.up();
    const [scaled] = await scene(1);
    assert.ok(scaled.width > 400);
    assert.equal(scaled.width, scaled.height * 2);
    await page.keyboard.press("ControlOrMeta+x");
    await scene(0);
    await move(110, 175);
    await page.keyboard.press("ControlOrMeta+v");
    const [copy] = await scene(1);
    assert.equal(copy.width, scaled.width);
    await paste();
    assert.equal((await scene(2))[1].width, 280);
    await page.keyboard.press("ControlOrMeta+z");
    const saved = await scene(1);
    await call("restore", { version: 1, items: [] });
    await call("restore", { version: 1, items: saved });
    await move(copy.x + 110, copy.y + 90);
    await page.mouse.down();
    await page.mouse.up();
    assert.ok(
        await page.evaluate(
            async () => (await window.call("snapshotSelection")).png.size > 0,
        ),
    );
    await page.keyboard.press("Delete");
    await scene(0);
    await assert.rejects(
        call("restore", {
            version: 1,
            items: [{ ...copy, raster: { data: "https://invalid.test/" } }],
        }),
    );
    await call("lock", true);
    await paste();
    await scene(0);
    console.log(
        "Whiteboard image clipboard, transform, history, selection and restore passed",
    );
}
(async () => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
        await run(browser);
    } finally {
        await browser.close();
    }
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
