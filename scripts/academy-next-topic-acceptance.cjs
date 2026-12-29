// Real extension in an isolated browser. No Math Academy account is used.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openTestBoard } = require("./acceptance-whiteboard.cjs");

const host = "https://www.mathacademy.com";
const completed = "/tasks/10/topics/20/lesson";
const completedReview = "/tasks/10/topics/20/review";
const completedQuiz = "/tasks/10/tests/20/completed";
const review = "/tasks/11/topics/21/review";
const listen = "/tasks/12/topics/22/listen";
const quiz = "/tasks/13/tests/23/start";
const extension = path.resolve(process.env.ANNOTATION_EXTENSION_SOURCE || "browser");
const queue = (...links) => `<div id="incompleteTasks">${links.map(href =>
    `<div class="taskUnlocked"><div style="display:none"><a class="taskStartButton" href="${href}">Start</a></div></div>`
).join("")}</div>`;
const currentQueue = (...links) => `<div id="i532">${links.map(href =>
    `<div id="task-${/^\/tasks\/(\d+)\//.exec(href)?.[1]}" class="c971" data-task-href="${href}"><span class="taskTypeUnlocked">Lesson</span></div>`
).join("")}</div><div id="dailyGoalFrame"><div>Today</div><table><tr><td>149/100 XP</td></tr></table></div>`;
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
const currentCompletion = withEvent => `
    <button id="finish" onclick="finishTopic()">Show result</button>
    <section id="opaqueResult" hidden>
        <div>Congratulations! You've completed the review.</div>
        <div>You've been awarded all of the task's 6 XP, plus a bonus of 2 XP for answering the first three questions correctly.</div>
        <div><div style="cursor:pointer" ${withEvent ? "onclick" : "onmousedown"}="nativeContinue()">Continue</div></div>
    </section>
    <script>
        function finishTopic() {
            sessionStorage.setItem('completionSaved', 'yes');
            document.getElementById('opaqueResult').hidden = false;
        }
        function nativeContinue() {
            sessionStorage.setItem('nativeExit', 'yes');
            location.href = '/learn';
        }
        ${withEvent ? `class acT {
            static taskId = 10;
            static equal() { return false; }
            static post(source,type,id,callback) {
                sessionStorage.setItem('exit', JSON.stringify([source,type,id]));
                callback({result:true,error:null,data:null});
            }
        }` : ''}
    </script>`;

async function main() {
    const profile = await fs.promises.mkdtemp(path.join(
        process.env.ANNOTATION_EVIDENCE || os.tmpdir(), "next-topic-",
    ));
    const { browser: context, dispose } = await openTestBoard(undefined, {
        profile, source: extension, channel: process.env.ANNOTATION_BROWSER_CHANNEL || "msedge",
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
        let home, status, generated, homepageVisits, reads, pendingRead, generatedReads, resultPage = completion;
        await context.route("https://**/*", async route => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin !== host) return route.abort();
            if ([completed, completedReview, completedQuiz].includes(url.pathname)) {
                return route.fulfill({ contentType: "text/html", body: resultPage });
            }
            if (url.pathname === "/learn") {
                if (request.isNavigationRequest()) homepageVisits++;
                else {
                    reads++;
                    if (pendingRead) await pendingRead;
                }
                return route.fulfill({
                    status, contentType: "text/html",
                    body: typeof home === "function" ? home(reads) : home,
                });
            }
            if (url.pathname === "/api/new-tasks") {
                generatedReads++;
                return route.fulfill({ json: typeof generated === "function" ? generated(generatedReads) : generated });
            }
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
        const begin = async (html, code = 200, source = completed, result = completion) => {
            home = html + '<div id="dailyGoalPoints">149/100 XP</div>';
            status = code;
            resultPage = result;
            homepageVisits = reads = generatedReads = 0;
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

        for (const [message, change, named = true] of [
            ["You've been awarded all of the task's 8 XP, plus a bonus of 3 XP for answering every question correctly.", "+11 XP"],
            ["You've been awarded 1 of the task's 6 XP.", "+1 XP"],
            ["You've been assigned a penalty of -4 XP for this task.", "-4 XP"],
            ["You've been awarded all of the task's 6 XP, plus a bonus of 2 XP for answering the first three questions correctly.", "+8 XP", false],
        ]) {
            await begin(queue(review));
            await page.evaluate(({text, named}) => {
                delete window.studentLesson;
                const result = document.createElement("div");
                if (named) result.id = "finalScreen-pointsMessage";
                result.textContent = text;
                document.querySelector("#finalScreen").append(result);
            }, {text: message, named});
            await finish();
            await page.waitForURL(host + review);
            await checkChange(change, change.startsWith("+") ? "rgb(0, 128, 0)" : "rgb(179, 38, 30)");
        }

        // A completed result may be inserted after document_end, and the
        // native Continue control need not be an anchor or expose a stable ID.
        await begin(queue(review));
        await page.evaluate(() => {
            const screen = document.getElementById("finalScreen");
            const wrapper = document.createElement("div");
            wrapper.hidden = true;
            screen.replaceWith(wrapper);
            wrapper.append(screen);
            screen.querySelector("#finalScreen-buttonBar").innerHTML = '<button type="button">Continue</button>';
            screen.hidden = false;
        });
        await page.locator("#finalScreen button:not(#annotationcapture-next-topic)").waitFor({ state: "attached" });
        assert.equal(await next.isVisible(), false);
        assert.equal(reads, 0);
        await page.evaluate(() => document.getElementById("finalScreen").parentElement.hidden = false);
        await page.waitForURL(host + review);
        await checkChange("+9 XP", "rgb(0, 128, 0)");

        // Current server HTML uses row destinations, a renamed result screen
        // and a callback-based native task event.
        await begin(currentQueue(review, quiz, listen), 200, completedReview, currentCompletion(true));
        home = currentQueue(review, quiz, listen);
        await finish();
        await page.waitForURL(host + review);
        await checkChange("+8 XP", "rgb(0, 128, 0)");
        assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem("exit"))),
            ["task", "onExit", 10]);

        await begin(currentQueue() + '<div id="i1013"></div>', 200, completedReview, currentCompletion(true));
        home = currentQueue() + '<div id="i1013"></div>';
        generated = { result: true, error: null, data: { tasks: [{ id: 13, type: "Quiz", test: { id: 23 } }] } };
        await finish();
        await page.waitForURL(host + quiz);
        await checkChange("+8 XP", "rgb(0, 128, 0)");

        // If a later site bundle hides the event helper, its actual Continue
        // handler must run once and the live dashboard should open its first row.
        await begin(currentQueue(listen), 200, completedReview, currentCompletion(false));
        home = currentQueue(listen);
        await page.evaluate(() => sessionStorage.removeItem("nativeExit"));
        await finish();
        await page.waitForURL(host + listen);
        await output.waitFor();
        assert.equal(await output.textContent(), "+8 XP");
        assert.equal(await page.evaluate(() => sessionStorage.getItem("nativeExit")), "yes");
        assert.equal(await page.evaluate(() => sessionStorage.getItem("annotationcapture.nextTopicPending")), null);
        assert.equal(homepageVisits, 1);
        assert.equal(reads, 0);

        await begin(currentQueue(review), 200, completedQuiz, `
            <button id="finish" onclick="document.getElementById('opaqueResult').hidden=false">Show result</button>
            <section id="opaqueResult" hidden><h1>Assessment results</h1><div><button>Done</button></div></section>`);
        await finish();
        await page.waitForURL(host + review);
        assert.equal(homepageVisits, 0);
        assert.equal(reads, 1);
        assert.equal(await output.isVisible(), false);

        await begin(queue());
        home = count => count === 1 ? queue(completed, review) : queue(listen);
        await finish();
        await page.waitForURL(host + listen);
        assert.equal(reads, 2, "Wait for the completed task to leave the head of the queue");
        assert.equal(homepageVisits, 0);
        assert.equal(await output.textContent(), "+9 XP");

        await begin(queue() + '<div id="selectingTasks"></div>');
        generated = count => count === 1 ? [] : [{ id: 13, type: "Quiz", test: { id: 23 } }];
        await finish();
        await page.waitForURL(host + quiz);
        assert.equal(generatedReads, 2, "Wait for the site's task generation feed");
        await checkChange("+9 XP", "rgb(0, 128, 0)");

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
        await dispose();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
