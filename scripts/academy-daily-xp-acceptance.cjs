// Isolated browser, real extension, synthetic Math Academy pages only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const extension = path.resolve(process.env.ANNOTATION_EXTENSION_SOURCE || "browser");
const evidence = process.env.ANNOTATION_EVIDENCE;
const host = "https://www.mathacademy.com";
const lesson = "/tasks/1/topics/2/lesson";
const points = value => `<table><tr><td id="dailyGoalPoints">
    ${value}
</td></tr></table><div class="taskPoints">999 XP</div>`;

async function main() {
    assert.ok(evidence && path.isAbsolute(evidence));
    fs.mkdirSync(evidence, { recursive: true });
    const profile = fs.mkdtempSync(path.join(evidence, "daily-xp-"));
    const context = await chromium.launchPersistentContext(profile, {
        channel: process.env.ANNOTATION_BROWSER_CHANNEL || "msedge",
        headless: true,
        args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
    });
    try {
        const page = context.pages()[0];
        page.setDefaultTimeout(6000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        let home, reads = 0, pending;
        await context.route("https://**/*", async route => {
            const request = route.request();
            const url = new URL(request.url());
            if (!["mathacademy.com", "www.mathacademy.com"].includes(url.hostname)) return route.abort();
            if (url.pathname === "/learn" && !request.isNavigationRequest()) {
                reads++;
                assert.equal(request.method(), "GET");
                assert.equal(url.origin, new URL(page.url()).origin);
                const reply = home;
                if (pending) await pending;
                return route.fulfill({ contentType: "text/html", ...reply });
            }
            return route.fulfill({ contentType: "text/html", body:
                '<style>button{display:none}body{height:200vh}</style>' +
                '<input id="answer" placeholder="Answer"><a href="#next">Continue</a>' });
        });
        const panel = page.locator("#annotationcapture-daily-xp");
        const toggle = page.getByRole("button", { name: "Today's XP" });
        const output = panel.locator("output");
        const check = async text => {
            await output.getByText(text, { exact: true }).waitFor();
            assert.equal(await output.textContent(), text);
            assert.equal(await toggle.getAttribute("aria-expanded"), "true");
        };
        const closed = async () => {
            assert.equal(await toggle.getAttribute("aria-expanded"), "false");
            assert.equal(await output.isVisible(), false);
        };
        for (const path of ["/learn", "/topics/2", "/tasks/1/tests/2/start", "/tasks/1/multisteps/2",
            "/tasks/1/topics/2/completed", "/tasks/x/topics/2/lesson"]) {
            await page.goto(host + path);
            assert.equal(await panel.count(), 0, path);
        }
        for (const mode of ["review", "listen", "lesson"]) {
            await page.goto((mode === "listen" ? "https://mathacademy.com" : host) + lesson.replace("lesson", mode));
            await toggle.waitFor();
            await closed();
        }
        assert.equal(reads, 0);
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
        await worker.evaluate(async () => {
            const xp = chrome.runtime.getManifest().content_scripts.find(s => s.js.includes("math-academy/daily-xp.js"));
            const [tab] = await chrome.tabs.query({ url: xp.matches });
            await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: xp.js });
        });
        assert.equal(await panel.count(), 1);
        const assertDocked = async () => {
            const box = await toggle.boundingBox();
            assert.equal(box.x + box.width, page.viewportSize().width);
            assert.equal(box.y + box.height / 2, page.viewportSize().height / 2);
        };
        await assertDocked();
        await page.setViewportSize({ width: 360, height: 480 });
        await page.evaluate(() => scrollTo(0, 100));
        await assertDocked();
        await page.screenshot({ path: path.join(evidence, "closed.png") });
        home = { body: points("42/30 XP") };
        await toggle.click();
        await check("42XP");
        await page.screenshot({ path: path.join(evidence, "open.png") });
        await output.click();
        await check("42XP");
        await page.locator("#answer").click();
        await closed();
        assert.ok(await page.locator("#answer").evaluate(n => document.activeElement === n));
        home = { body: points("0 / 50 XP") };
        await toggle.press("Enter");
        await check("0XP");
        await page.keyboard.press("Escape");
        await closed();
        for (const reply of [{ status: 503, body: points("3/30 XP") }, { body: points("—") },
            { body: "<div>123 XP</div>" }, { status: 302, headers: { location: "/login" } }]) {
            home = reply;
            await toggle.click();
            await check("XP unavailable");
            await toggle.click();
            await closed();
        }
        let release;
        pending = new Promise(resolve => { release = resolve; });
        home = { body: points("1/20 XP") };
        const started = page.waitForRequest(host + "/learn");
        try {
            await toggle.click();
            await started;
            await check("…");
            await page.locator("#answer").click();
            await closed();
            pending = undefined;
            home = { body: points("1,203/100 XP") };
            await toggle.click();
            await check("1203XP");
        } finally {
            release();
        }
        await check("1203XP");
        assert.equal(reads, 8);
        assert.deepEqual(errors, []);
        const back = page.getByRole("button", { name: "Return to last Topic" });
        const returnFrom = async (paths, target) => {
            for (const path of paths) {
                await page.goto(host + path);
                await back.waitFor();
                assert.equal(await toggle.count(), 0);
                assert.equal(await back.textContent(), "");
                const box = await back.boundingBox();
                assert.equal(box.x + box.width, page.viewportSize().width);
                assert.equal(await panel.count(), 1);
            }
            await page.screenshot({ path: path.join(evidence, "return.png") });
            await back.click();
            await page.waitForURL(host + target);
            await toggle.waitFor();
            assert.equal(await back.count(), 0);
        };
        await returnFrom(["/topics/70/review", "/topics/42", "/courses/8/outline"], lesson);
        const review = "/tasks/9/topics/8/review";
        await page.goto(host + review);
        await toggle.waitFor();
        await page.goto(host + "/learn/?tab=tasks");
        assert.equal(await panel.count(), 0);
        await returnFrom(["/topics/2?brushUp=true", "/topics/3"], review);
        await page.evaluate(() => history.pushState({}, "", "/topics/52"));
        await back.waitFor();
        await page.evaluate(() => history.pushState({}, "", "/learn"));
        assert.equal(await panel.count(), 0);
        await page.evaluate(() => history.pushState({}, "", "/courses"));
        await back.waitFor();
        await back.press("Enter");
        await page.waitForURL(host + review);
        await toggle.waitFor();
        await page.goto(host + "/logout");
        await page.goto(host + "/topics/4");
        await worker.evaluate(async () => {
            if ((await chrome.storage.local.get("academyLastTopic")).academyLastTopic) throw Error("stale return");
        });
        assert.equal(await panel.count(), 0);
        assert.equal(reads, 8);
        assert.deepEqual(errors, []);
        console.log("Daily XP and return passed: study, home, read-only chains, latest task, history, sign-out and XP requests.");
    } finally {
        await context.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
