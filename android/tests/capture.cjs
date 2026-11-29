// Use only synthetic frames and an isolated browser profile for the mobile renderer regression.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assets = process.argv[2];
if (!assets) throw Error("Pass the APK's generated asset directory");
(async () => {
    const browser = await chromium.launch({
        headless: true,
        ...(process.env.TEST_CHROMIUM
            ? { executablePath: process.env.TEST_CHROMIUM }
            : {}),
    });
    try {
        const context = await browser.newContext({
            viewport: { width: 412, height: 825 },
            deviceScaleFactor: 2,
            hasTouch: true,
            isMobile: true,
        });
        const fixture = await context.newPage();
        await fixture.setContent(
            "<style>body{background:white;font:20px sans-serif}</style><p>2 + 2 =</p>",
        );
        const frame = await fixture.screenshot();
        await fixture.close();
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.route(
            "https://appassets.androidplatform.net/**",
            async (route) => {
                const name = decodeURIComponent(
                    new URL(route.request().url()).pathname,
                ).slice(1);
                if (name === "frame.png")
                    return route.fulfill({
                        contentType: "image/png",
                        body: frame,
                    });
                return route.fulfill({
                    path: path.join(assets, name),
                    ...(name.endsWith(".mjs")
                        ? { contentType: "text/javascript" }
                        : {}),
                });
            },
        );
        await page.addInitScript(() => {
            window.audit = { archives: [], closed: false };
            window.AndroidCapture = {
                loadSession: () => "null",
                saveSession: () => {},
                call(id, method, args) {
                    const values = JSON.parse(args);
                    if (method === "archive")
                        window.audit.archives.push(...values);
                    if (method === "close") window.audit.closed = true;
                    if (method === "error") throw Error(values[0]);
                    setTimeout(
                        () =>
                            window.captureReply(
                                id,
                                true,
                                method === "archive"
                                    ? { id: values[0].id }
                                    : null,
                            ),
                        0,
                    );
                },
            };
        });
        await page.goto(
            "https://appassets.androidplatform.net/capture.html?mode=full",
        );
        try {
            await page.waitForFunction(
                () => document.body.dataset.acReady === "true",
                null,
                { timeout: 12000 },
            );
        } catch (error) {
            throw Error(
                "共享编辑器未启动 " + errors.join(" | ") + " " + error.message,
            );
        }
        const input = await context.newCDPSession(page);
        for (const [type, x, y] of [
            ["touchStart", 170, 330],
            ["touchMove", 190, 345],
            ["touchMove", 225, 365],
            ["touchEnd", 0, 0],
        ])
            await input.send("Input.dispatchTouchEvent", {
                type,
                touchPoints:
                    type === "touchEnd"
                        ? []
                        : [{ x, y, force: 0.6, radiusX: 2, radiusY: 2 }],
            });
        await page.waitForTimeout(180);
        await page.evaluate(() =>
            window.dispatchEvent(new Event("ac-android-finish")),
        );
        await page.waitForFunction(() => window.audit.closed, null, {
            timeout: 9000,
        });
        const saved = await page.evaluate(() => window.audit.archives[0]);
        assert.equal(saved.rect.width, 824);
        assert.ok(
            saved.annotations.canvas.objects.some((object) =>
                /path/i.test(object.type),
            ),
            "finger stroke missing from shared Fabric archive",
        );
        assert.ok(saved.png.startsWith("data:image/png;base64,"));
        await page.reload();
        await page.waitForFunction(
            () => document.body.dataset.acReady === "true",
        );
        const board = await page.locator("#ac-whiteboard").boundingBox();
        assert.ok(
            board &&
                board.x >= 0 &&
                board.y >= 0 &&
                board.x + board.width <= 413 &&
                board.y + board.height <= 826,
            "快速白板入口超出手机视口 " + JSON.stringify(board),
        );
        await input.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: [
                { x: board.x + board.width / 2, y: board.y + board.height / 2 },
            ],
        });
        await page.waitForTimeout(550);
        await input.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [],
        });
        await page.locator("#draw_whiteboard_center").tap({ timeout: 4000 });
        await page
            .locator("#ac-whiteboard-remove")
            .waitFor({ state: "visible", timeout: 4000 });
        await page.locator("#ac-whiteboard-remove").tap();
        await page.goto(
            "https://appassets.androidplatform.net/capture.html?mode=region",
        );
        await page.waitForFunction(
            () => document.body.dataset.acReady === "true",
        );
        const hit = await page.evaluate(() => ({
            targets: document
                .elementsFromPoint(132, 350)
                .map((el) => el.id || el.className || el.tagName),
            viewport: [
                innerWidth,
                innerHeight,
                document.documentElement.clientWidth,
                document.documentElement.clientHeight,
            ],
            scale: devicePixelRatio,
            canvas: document
                .getElementById("main_photo")
                .getBoundingClientRect()
                .toJSON(),
        }));
        for (const [type, x, y] of [
            ["touchStart", 132, 350],
            ["touchMove", 180, 400],
            ["touchMove", 305, 465],
            ["touchEnd", 0, 0],
        ])
            await input.send("Input.dispatchTouchEvent", {
                type,
                touchPoints:
                    type === "touchEnd"
                        ? []
                        : [{ x, y, force: 0.5, radiusX: 2, radiusY: 2 }],
            });
        await page.evaluate(() =>
            window.dispatchEvent(new Event("ac-android-finish")),
        );
        await page.waitForFunction(() => window.audit.closed);
        const crop = await page.evaluate(() => window.audit.archives[0].rect);
        assert.ok(
            crop.width > 200 &&
                crop.width < 600 &&
                crop.height > 80 &&
                crop.height < 350,
            JSON.stringify({ crop, hit }),
        );
        assert.deepEqual(errors, []);
        console.log(
            "Full-frame touch ink and region crop archived through the shared capture renderer",
        );
    } finally {
        await browser.close();
    }
})().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
});
