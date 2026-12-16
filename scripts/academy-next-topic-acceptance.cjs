// Real extension in an isolated browser. No Math Academy account is used.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const host = "https://www.mathacademy.com";
const completed = "/tasks/10/topics/20/lesson";
const completedReview = "/tasks/10/topics/20/review";
const review = "/tasks/11/topics/21/review";
const listen = "/tasks/12/topics/22/listen";
const quiz = "/tasks/13/tests/23/start";
const extension = path.resolve(process.env.ANNOTATION_EXTENSION_SOURCE || "browser");
const queue = (...links) => `<div id="incompleteTasks">${links.map(href =>
    `<div class="taskUnlocked"><div style="display:none"><a class="taskStartButton" href="${href}">Start</a></div></div>`
).join("")}</div>`;
const completion = `
    <button id="finish" onclick="finishTopic()">Show result</button>
    <section id="finalScreen" hidden>
        <h1>Lesson complete</h1>
        <div id="finalScreen-buttonBar"><a id="finalScreen-doneButton" href="/learn">Continue</a></div>
    </section>
    <script>
        window.studentLesson = { taskId: 10, lesson: { taskPoints: 7, pointsAwarded: 9 } };
        function finishTopic() {
            const screen = document.getElementById('finalScreen');
            sessionStorage.setItem('completionSaved', 'yes');
            sessionStorage.removeItem('xpAtFirstFrame');
            screen.hidden = false;
            requestAnimationFrame(() => {
                sessionStorage.setItem('xpAtFirstFrame', String(screen.getClientRects().length > 0));
            });
        }
        const TaskEvent = {postSync: async (...args) => sessionStorage.setItem('exit', JSON.stringify(args))};
    </script>`;

async function main() {
    const profile = await fs.promises.mkdtemp(path.join(
        process.env.ANNOTATION_EVIDENCE || os.tmpdir(), "next-topic-",
    ));
    const context = await chromium.launchPersistentContext(profile, {
        channel: process.env.ANNOTATION_BROWSER_CHANNEL || "msedge",
        headless: true,
        args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
    });
    try {
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
        const page = context.pages()[0];
        page.setDefaultTimeout(9000);
        const options = await context.newPage();
        await options.goto(new URL("/options.html", worker.url()).href);
        const toggle = options.getByRole("switch", { name: "专注模式" });
        await options.waitForFunction(() => !document.getElementById("focus-mode").disabled);
        assert.equal(await toggle.isChecked(), true, "Focus mode defaults on");
        const setFocus = async enabled => {
            await toggle.setChecked(enabled);
            await options.getByRole("status").filter({ hasText: enabled ? "已开启" : "已关闭" }).waitFor();
        };
        let home, status, generated, homepageVisits, reads, pendingRead;
        await context.route("https://**/*", async route => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin !== host) return route.abort();
            if ([completed, completedReview].includes(url.pathname)) {
                return route.fulfill({ contentType: "text/html", body: completion });
            }
            if (url.pathname === "/learn") {
                if (request.isNavigationRequest()) homepageVisits++;
                else {
                    reads++;
                    if (pendingRead) await pendingRead;
                }
                return route.fulfill({ status, contentType: "text/html", body: home });
            }
            if (url.pathname === "/api/new-tasks") return route.fulfill({ json: generated });
            if ([review, listen, quiz].includes(url.pathname)) {
                return route.fulfill({ contentType: "text/html", body: "<h1>Native task entry</h1>" });
            }
            return route.abort();
        });
        const next = page.getByRole("button", { name: "THE NEXT TOPIC" });
        const panel = page.locator("#annotationcapture-daily-xp");
        const output = panel.locator("output");
        const checkChange = async (value, color) => {
            await output.waitFor();
            assert.equal(await output.textContent(), value);
            assert.equal(await output.evaluate(el => getComputedStyle(el).color), color);
            assert.equal(await page.getByRole("button", { name: "Today's XP" }).count(), 0);
            assert.equal(await page.evaluate(() => sessionStorage.getItem("annotationcapture.topicXP")), null);
            assert.equal(reads, 1);
        };
        const begin = async (html, code = 200, source = completed) => {
            home = html + '<div id="dailyGoalPoints">149/100 XP</div>';
            status = code;
            homepageVisits = reads = 0;
            await page.goto(host + source);
            await page.locator("#annotationcapture-next-topic").waitFor({ state: "attached" });
            assert.equal(await next.isVisible(), false);
            assert.equal(reads, 0);
        };
        const finish = () => page.getByRole("button", { name: "Show result" }).click();
        const prepare = async (html, code = 200) => {
            await begin(html, code);
            await finish();
            await next.waitFor();
            assert.equal(await page.getByRole("link", { name: "Continue" }).count(), 1);
            assert.equal(reads, 0);
        };
        const enter = async entry => {
            await Promise.all([page.waitForURL(host + entry), next.click()]);
            assert.equal(await output.isVisible(), false);
            assert.equal(homepageVisits, 0);
            assert.equal(reads, 1);
            assert.equal(await page.evaluate(() => sessionStorage.getItem("completionSaved")), "yes");
            assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem("exit"))),
                ["task", "onExit", 10]);
        };
        for (const entry of [review, listen, quiz]) {
            let release;
            pendingRead = new Promise(resolve => { release = resolve; });
            await begin(queue(entry, ...[quiz, review, listen].filter(other => other !== entry)));
            try {
                await finish();
                await page.getByRole("status").filter({ hasText: "Finding the next task" }).waitFor();
                assert.equal(await page.getByRole("heading", { name: "Lesson complete" }).isVisible(), false);
                assert.equal(await next.isVisible(), false);
                await page.waitForFunction(() => sessionStorage.getItem("xpAtFirstFrame") === "false");
            } finally {
                pendingRead = undefined;
                release();
            }
            await page.waitForURL(host + entry);
            await checkChange("+9 XP", "rgb(0, 128, 0)");
            if (entry === review && process.env.ANNOTATION_EVIDENCE) {
                await page.setViewportSize({ width: 360, height: 480 });
                await page.screenshot({ path: path.join(profile, "..", "gain.png") });
            }
            await page.keyboard.press("Escape");
            await output.waitFor({ state: "hidden" });
            assert.equal(homepageVisits, 0);
            assert.equal(reads, 1);
            const saved = await page.evaluate(() => ({
                completed: sessionStorage.getItem("completionSaved"),
                exit: JSON.parse(sessionStorage.getItem("exit")),
            }));
            assert.deepEqual(saved, { completed: "yes", exit: ["task", "onExit", 10] });
        }

        await begin(queue(listen), 200, completedReview);
        await page.evaluate(() => {
            delete window.studentLesson;
            window.studentReview = { taskId: 10, pointsAwarded: -3, taskPoints: 5 };
        });
        await finish();
        await page.waitForURL(host + listen);
        await checkChange("-3 XP", "rgb(179, 38, 30)");
        if (process.env.ANNOTATION_EVIDENCE) {
            await page.screenshot({ path: path.join(profile, "..", "loss.png") });
        }
        await page.getByRole("button", { name: "Close XP" }).click();
        assert.equal(await worker.evaluate(async () =>
            (await chrome.storage.local.get("academyDailyXP")).academyDailyXP?.value), "149XP");
        await page.getByRole("button", { name: "Today's XP" }).click();
        await panel.locator('output[aria-busy=false]').waitFor();
        await output.getByText("149XP", { exact: true }).waitFor();
        assert.equal(await output.getAttribute("data-change"), null);
        assert.equal(reads, 2);

        for (const points of [0, 2, null]) {
            await begin(queue(review));
            await page.evaluate(value => { window.studentLesson.lesson.pointsAwarded = value; }, points);
            await finish();
            await page.waitForURL(host + review);
            if (points === 0) {
                await checkChange("0 XP", "rgb(96, 96, 96)");
                await output.waitFor({ state: "hidden" });
            }
            if (points === 2) {
                await checkChange("+2 XP", "rgb(0, 128, 0)");
                await page.reload();
            }
            await page.getByRole("button", { name: "Today's XP" }).waitFor();
            assert.equal(await output.isVisible(), false);
            assert.equal(reads, 1);
        }

        for (const [message, change] of [
            ["You've been awarded all of the task's 8 XP, plus a bonus of 3 XP for answering every question correctly.", "+11 XP"],
            ["You've been awarded 1 of the task's 6 XP.", "+1 XP"],
            ["You've been assigned a penalty of -4 XP for this task.", "-4 XP"],
        ]) {
            await begin(queue(review));
            await page.evaluate(text => {
                delete window.studentLesson;
                const result = document.createElement("div");
                result.id = "finalScreen-pointsMessage";
                result.textContent = text;
                document.querySelector("#finalScreen").append(result);
            }, message);
            await finish();
            await page.waitForURL(host + review);
            await checkChange(change, change.startsWith("+") ? "rgb(0, 128, 0)" : "rgb(179, 38, 30)");
        }

        await begin(queue());
        await finish();
        await page.getByRole("status").filter({ hasText: /No next task/ }).waitFor();
        assert.equal(await next.isVisible(), true);
        assert.equal(homepageVisits, 0);

        let release;
        pendingRead = new Promise(resolve => { release = resolve; });
        await begin(queue(review));
        try {
            await finish();
            await page.getByRole("status").filter({ hasText: "Finding the next task" }).waitFor();
            await setFocus(false);
            await next.waitFor();
            assert.equal(await next.isEnabled(), true);
        } finally {
            pendingRead = undefined;
            release();
        }
        await options.reload();
        await options.waitForFunction(() => !document.getElementById("focus-mode").disabled);
        assert.equal(await toggle.isChecked(), false, "Explicitly disabled mode survives options reload");
        assert.equal(page.url(), host + completed, "Turning focus off cancels automatic continuation");
        assert.equal(await page.evaluate(() => sessionStorage.getItem("annotationcapture.topicXP")), null);

        for (const entry of [review, listen, quiz]) {
            await prepare(queue(entry, ...[quiz, review, listen].filter(other => other !== entry)));
            await enter(entry);
        }

        generated = [
            { id: 12, type: "Listen", topic: { id: 22 } },
            { id: 13, type: "Quiz", test: { id: 23 } },
        ];
        await prepare(queue() + '<div id="selectingTasks"></div>');
        await enter(quiz);

        for (const [html, code, message] of [
            [queue(), 200, /No next task/],
            [queue(review), 202, /Could not open/],
            [queue("https://example.invalid/tasks/11/topics/21/review", review), 200, /Could not open/],
        ]) {
            await prepare(html, code);
            await next.click();
            await page.getByRole("status").filter({ hasText: message }).waitFor();
            assert.equal(page.url(), host + completed);
            assert.equal(await next.isEnabled(), true);
            assert.equal(homepageVisits, 0);
            home = queue(review);
            status = 200;
            reads = 0;
            await enter(review);
        }
        console.log("Verified focus, signed Topic XP, dismissal, daily XP, automatic and manual Review/Listen/Quiz, cancellation and retry.");
    } finally {
        await context.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
