// Isolated browser, real extension, synthetic Math Academy pages only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { openTestBoard } = require("./acceptance-whiteboard.cjs");

const extension = path.resolve(process.env.ANNOTATION_EXTENSION_SOURCE || "browser");
const evidence = process.env.ANNOTATION_EVIDENCE;
const host = "https://www.mathacademy.com";
const lesson = "/tasks/1/topics/2/lesson";
const reviewHelp = current => `
    <div class="questionWidget-helpButton">?</div>
    <script>
        const events = [];
        ${current ? `
        class acT {
            static taskId = Number(location.pathname.split("/")[2]);
            static JT(...args) { events.push(args); return Promise.resolve(null); }
        }
        class abf {
            taskType = "Review";
            context = { type: "question", id: 67 };
            show() {
                this.alV = document.createElement("div");
                this.alV.id = "helpMenu-reviewTopic";
                this.alV.textContent = "Review topic to brush up";
                this.alV.onclick = this.zF.bind(this);
                document.body.append(this.alV);
            }
            hide() { this.alV.remove(); }
            zF() { events.push("original"); }
        }
        ` : `
        const TaskEvent = { postSync: async (...args) => events.push(args) };
        class HelpMenu {
            taskType = "Review";
            context = { type: "question", id: 67 };
            show() {
                this.reviewTopicItem = document.createElement("div");
                this.reviewTopicItem.id = "helpMenu-reviewTopic";
                this.reviewTopicItem.textContent = "Review topic to brush up";
                this.reviewTopicItem.onmousedown = this.onMouseDownReviewTopic.bind(this);
                document.body.append(this.reviewTopicItem);
            }
            hide() { this.reviewTopicItem.remove(); }
            onMouseDownReviewTopic() { events.push("original"); }
        }
        `}
        document.querySelector(".questionWidget-helpButton").onmouseover = () => new ${current ? "abf" : "HelpMenu"}().show();
    </script>`;
const points = value => `<table><tr><td id="dailyGoalPoints">
    ${value}
</td></tr></table><div class="taskPoints">999 XP</div>`;

async function main() {
    assert.ok(evidence && path.isAbsolute(evidence));
    fs.mkdirSync(evidence, { recursive: true });
    const profile = fs.mkdtempSync(path.join(evidence, "daily-xp-"));
    const { browser: context, dispose } = await openTestBoard(undefined, {
        profile, source: extension, channel: process.env.ANNOTATION_BROWSER_CHANNEL || "msedge",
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
                '<input id="answer" placeholder="Answer"><a href="#next">Continue</a>' +
                (url.pathname.match(/\/review\/?$/) ? reviewHelp(url.hostname === "mathacademy.com") : "") });
        });
        const panel = page.locator("#annotationcapture-daily-xp");
        const mainButton = panel.locator("#board");
        const reveal = async (target = page) => {
            const board = target.locator("#annotationcapture-daily-xp #board");
            await board.hover();
        };
        const clickXP = async () => {
            await reveal();
            await toggle.click();
        };
        const toggle = page.getByRole("button", { name: "Today's XP" });
        const output = panel.locator("output");
        const check = async (text, busy = false) => {
            await panel.locator('output[aria-busy="' + busy + '"]').waitFor();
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
            await mainButton.waitFor();
            const box = await mainButton.boundingBox();
            assert.equal(box.x + box.width, page.viewportSize().width);
            assert.equal(box.y + box.height / 2, page.viewportSize().height / 2);
        };
        await assertDocked();
        await page.setViewportSize({ width: 360, height: 480 });
        await page.evaluate(() => scrollTo(0, 100));
        await assertDocked();
        await page.screenshot({ path: path.join(evidence, "closed.png") });
        home = { body: points("42/30 XP") };
        const startHover = page.waitForRequest(host + "/learn");
        await reveal();
        await toggle.hover();
        await startHover;
        await clickXP();
        await check("42XP");
        assert.equal(reads, 1, "Hover and click share the same read");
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
            await clickXP();
            await check("0XP");
            await clickXP();
            await closed();
        }
        let release;
        pending = new Promise(resolve => { release = resolve; });
        home = { body: points("1/20 XP") };
        const started = page.waitForRequest(host + "/learn");
        try {
            await clickXP();
            await started;
            await check("0XP", true);
            await page.locator("#answer").click();
            await closed();
            pending = undefined;
            home = { body: points("1,203/100 XP") };
            await clickXP();
            await check("1203XP");
        } finally {
            release();
        }
        await check("1203XP");
        assert.equal(reads, 8);
        await clickXP();
        await page.reload();
        await toggle.waitFor();
        pending = new Promise(resolve => { release = resolve; });
        try {
            await clickXP();
            await check("1203XP", true);
            await output.evaluate(el => {
                window.firstText = el.firstChild;
            });
        } finally {
            pending = undefined;
            release();
        }
        await check("1203XP");
        assert.ok(await output.evaluate(el => el.firstChild === window.firstText), "Unchanged XP keeps its text node");
        await clickXP();
        home = { body: '<div id="overallXPFrame">99999 XP</div><div id="dailyGoalFrame"><div>Today</div><table><tr><td>1199/100 XP</td></tr></table></div>' };
        await clickXP();
        await check("1199XP");
        await clickXP();
        assert.equal(reads, 10);
        assert.deepEqual(errors, []);
        const back = page.getByRole("button", { name: "Return to last Topic" });
        const checkActive = async url => {
            const active = await worker.evaluate(async expected => {
                let current;
                for (let attempt = 0; attempt < 100; attempt++) {
                    current = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.url;
                    if (current === expected) break;
                    await new Promise(resolve => setTimeout(resolve, 30));
                }
                return current;
            }, url);
            assert.equal(active, url);
        };
        const returnInNewTab = async (target, keyboard = false) => {
            const original = page.url();
            await page.locator("#answer").fill("reading position");
            const created = context.waitForEvent("page", { timeout: 6000 });
            if (keyboard) await back.press("Enter");
            else { await reveal(); await back.click(); }
            const studyTab = await created;
            await studyTab.waitForURL(host + target, { timeout: 6000 });
            await studyTab.getByRole("button", { name: "Today's XP" }).waitFor();
            await checkActive(host + target);
            assert.equal(page.url(), original);
            assert.equal(await page.locator("#answer").inputValue(), "reading position");
            assert.equal(context.pages().length, 2);
            return studyTab;
        };
        const returnFrom = async (paths, target) => {
            for (const path of paths) {
                await page.goto(host + path);
                await back.waitFor();
                assert.equal(await toggle.count(), 0);
                assert.equal(await back.textContent(), "");
                await mainButton.waitFor();
                const box = await mainButton.boundingBox();
                assert.equal(box.x + box.width, page.viewportSize().width);
                assert.equal(await panel.count(), 1);
            }
            await page.screenshot({ path: path.join(evidence, "return.png") });
            const studyTab = await returnInNewTab(target);
            await studyTab.close();
            await page.bringToFront();
        };
        await returnFrom(["/topics/70/review", "/topics/42", "/courses/8/outline"], lesson);
        const review = "/tasks/9/topics/8/review";
        // A teacher tab can share extension storage with a student's active task.
        const teacher = await context.newPage();
        await teacher.goto("https://mathacademy.com/students/7/settings/course");
        const teacherPanel = teacher.locator("#annotationcapture-daily-xp");
        assert.equal(await worker.evaluate(async () =>
            (await chrome.storage.local.get("academyLastTopic")).academyLastTopic), lesson);
        assert.equal(await teacherPanel.count(), 0);
        await page.goto(host + review);
        await toggle.waitFor();
        await page.goto(host + "/students");
        assert.equal(await worker.evaluate(async () =>
            (await chrome.storage.local.get("academyLastTopic")).academyLastTopic), review);
        assert.equal(await teacherPanel.count(), 0);
        assert.equal(await panel.count(), 0);
        await teacher.close();
        await page.goto(host + "/learn/?tab=tasks");
        assert.equal(await panel.count(), 0);
        await returnFrom(["/topics/2?brushUp=true", "/topics/3"], review);
        await page.evaluate(() => history.pushState({}, "", "/topics/52"));
        await back.waitFor();
        await page.evaluate(() => history.pushState({}, "", "/students/7/activity"));
        assert.equal(await panel.count(), 0);
        await page.evaluate(() => history.pushState({}, "", "/learn"));
        assert.equal(await panel.count(), 0);
        await page.evaluate(() => history.pushState({}, "", "/courses"));
        await back.waitFor();
        const studyTab = await returnInNewTab(review, true);
        const actual = "https://mathacademy.com" + review + "/?resume=1#step3";
        await studyTab.goto(actual);
        await studyTab.locator("#answer").fill("unfinished answer");
        await page.bringToFront();
        await page.goto(host + "/topics/8?brushUp=true");
        await back.waitFor();
        await page.locator("#answer").fill("notes");
        await page.evaluate(() => scrollTo(0, 170));
        { await reveal(); await back.click(); }
        await checkActive(actual);
        assert.equal(context.pages().length, 2);
        assert.equal(studyTab.url(), actual);
        assert.equal(await studyTab.locator("#answer").inputValue(), "unfinished answer");
        assert.equal(page.url(), host + "/topics/8?brushUp=true");
        assert.equal(await page.locator("#answer").inputValue(), "notes");
        assert.equal(await page.evaluate(() => scrollY), 170);
        const brushUp = async () => {
            await studyTab.locator(".questionWidget-helpButton").hover();
            await studyTab.locator("#helpMenu-reviewTopic").click();
            await studyTab.locator("#helpMenu-reviewTopic").waitFor({ state: "detached", timeout: 3000 });
        };
        await brushUp();
        await checkActive(host + "/topics/8?brushUp=true");
        assert.equal(context.pages().length, 2);
        assert.equal(await page.locator("#answer").inputValue(), "notes");
        assert.equal(await page.evaluate(() => scrollY), 170);
        { await reveal(); await back.click(); }
        await checkActive(actual);
        await page.goto(host + "/topics/80");
        await studyTab.bringToFront();
        const created = context.waitForEvent("page", { timeout: 6000 });
        await brushUp();
        const reading = await created;
        const readonly = "https://mathacademy.com/topics/8";
        await reading.waitForURL(readonly, { timeout: 6000 });
        await checkActive(readonly);
        assert.equal(context.pages().length, 3);
        assert.equal(page.url(), host + "/topics/80");
        assert.equal(studyTab.url(), actual);
        assert.equal(await studyTab.locator("#answer").inputValue(), "unfinished answer");
        assert.deepEqual(await studyTab.evaluate(() => events), [
            ["question", "onReferenceTopic", 67], ["question", "onReferenceTopic", 67],
        ]);
        await reveal(reading);
            await reading.getByRole("button", { name: "Return to last Topic" }).click();
        await checkActive(actual);
        // Keep the source association even when another study tab becomes visible.
        for (const path of ["/tasks/10/multisteps/30", "/tasks/11/tests/44/start",
            "/tasks/11/tests/44", "/tasks/12/diagnostics/5", "/tasks/13/topics/3/practice"]) {
            await studyTab.goto(host + path);
            await studyTab.locator("#answer").fill("step in progress");
            await page.bringToFront();
            await page.goto(host + lesson);
            await reading.bringToFront();
            await reveal(reading);
            await reading.getByRole("button", { name: "Return to last Topic" }).click();
            await checkActive(host + path);
            assert.equal(await studyTab.locator("#answer").inputValue(), "step in progress");
            assert.equal(context.pages().length, 3);
        }
        await reading.close();
        await studyTab.close();
        await page.bringToFront();
        for (const path of ["/tasks/10/multisteps/30", "/tasks/11/tests/44/start",
            "/tasks/11/tests/44", "/tasks/12/diagnostics/5"]) {
            await page.goto(host + path);
            await page.goto(host + "/topics/21");
            await back.waitFor();
            const created = context.waitForEvent("page", { timeout: 6000 });
            { await reveal(); await back.click(); }
            const restored = await created;
            await restored.waitForURL(host + path);
            await restored.close();
            await page.bringToFront();
        }
        // load does not wait for an extension storage write. Watch both the
        // visible action during the redirect and the actual removal event.
        await page.addInitScript(() => {
            if (location.pathname !== "/topics/4") return;
            window.staleReturn = false;
            new MutationObserver(records => {
                for (const record of records) for (const node of record.addedNodes)
                    if (node.id === "annotationcapture-daily-xp") window.staleReturn = true;
            }).observe(document, { childList: true, subtree: true });
        });
        await worker.evaluate(async () => {
            const remaining = new Set(["academyLastTopic", "academyDailyXP"]);
            const before = await chrome.storage.local.get([...remaining]);
            if (!before.academyLastTopic || !before.academyDailyXP) throw Error("missing sign-out fixture");
            self.signOutCommitted = new Promise(resolve => {
                const observe = (changes, area) => {
                    if (area !== "local") return;
                    for (const [key, change] of Object.entries(changes))
                        if (change.newValue === undefined) remaining.delete(key);
                    if (remaining.size) return;
                    chrome.storage.onChanged.removeListener(observe);
                    resolve();
                };
                chrome.storage.onChanged.addListener(observe);
            });
        });
        await page.goto(host + "/logout");
        await page.goto(host + "/topics/4");
        await worker.evaluate(async () => {
            await Promise.race([self.signOutCommitted, new Promise((_, reject) =>
                setTimeout(() => reject(Error("sign-out storage not cleared")), 6000))]);
            const values = await chrome.storage.local.get(["academyLastTopic", "academyDailyXP"]);
            if (values.academyLastTopic || values.academyDailyXP) throw Error("stale return or daily XP");
        });
        assert.equal(await page.evaluate(() => window.staleReturn), false);
        assert.equal(await panel.count(), 0);
        assert.equal(reads, 10);
        await worker.evaluate(() => chrome.storage.local.set({
            academyDailyXP: { value: "99XP", day: new Date(0).toDateString(), time: 0 },
        }));
        await page.goto(host + lesson);
        home = { status: 503, body: "" };
        await clickXP();
        await check("XP unavailable");
        assert.deepEqual(errors, []);
        console.log("Daily XP, Brush Up and return passed: tab reuse, new tabs, preserved input and scroll, history, sign-out and XP requests.");
    } finally {
        await dispose();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
