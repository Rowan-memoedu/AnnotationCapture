// No live learning data or network writes. Optionally execute locally held MA
// widget sources with the same synthetic question and a stubbed grading API.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("./acceptance-chromium.cjs");
const { openTestBoard } = require("./acceptance-whiteboard.cjs");

const source = process.env.MA_CHOICE_SOURCE;
const vulnerable = process.argv.includes("--baseline");
const origin = "https://www.mathacademy.com";
const url = origin + "/tasks/1/topics/2/review";
const lesson = origin + "/tasks/1/topics/2/lesson";
const letter = value => `#questionWidget-choiceLetterCircle-3-${value}`;
const widgetSource = source ? ["question-widget.js", "multiple-choice-question-widget.js"]
    .map(name => fs.readFileSync(path.join(source, name), "utf8")).join("\n") : "";

function setup() {
    const root = document.getElementById("step-3");
    const question = { id: 3, taskId: 1, format: "MC", choice1: "12", choice2: "8", choice3: "15", choice4: "6", choice5: "5" };
    function create(tag, parent, id, cls, value) {
        const element = document.createElement(tag);
        if (id) element.id = id;
        if (cls) element.className = cls;
        if (value != null) element.textContent = value;
        parent.append(element);
        return element;
    }
    window.$ = id => document.getElementById(id);
    window.Core = {
        createDiv: (p, id, cls, value) => create("div", p, id, cls, value),
        createTable: (p, id, cls) => create("table", p, id, cls),
        createRow: p => p.insertRow(),
        createCell: (p, i, id, cls, value) => create("td", p, id, cls, value),
        killEvent(event) { event.preventDefault(); event.stopPropagation(); },
    };
    window.CalcWidget = { registerSkin() {} };
    window.__modalDialog = false;
    window.trace = [];
    window.requests = [];
    window.TaskEvent = { post(...args) { trace.push({ type: args[1], value: question.selectedChoice }); } };
    const submitAnswer = answer => {
        requests.push(structuredClone(answer));
        trace.push({ type: "submit-request", value: answer.selectedChoice });
        return new Promise(() => {});
    };
    window.APISync = { submitReviewAnswer: (_id, answer) => submitAnswer(answer),
        submitLessonAnswer: (_id, _topic, answer) => submitAnswer(answer) };
    const lessonPage = location.pathname.endsWith("/lesson");

    let widget;
    if (typeof MultipleChoiceQuestionWidget === "function") {
        widget = new MultipleChoiceQuestionWidget(root, question, { submitButton: true,
            taskType: lessonPage ? "Lesson" : "Review", taskId: 1, topicId: 2 });
        widget.renderBody();
        widget.renderButtonBar();
        widget.renderSpinner();
        widget.enable();
        root.style.display = "block";
    } else {
        // Reproduce the native global input contract without including vendor
        // code in the repository. The optional local-source run verifies it.
        root.classList.add("questionWidget");
        const table = Core.createTable(root, null, "questionWidget-choicesTable");
        const choices = new Map();
        const select = value => {
            question.selectedChoice = value == null ? null : "abcde".indexOf(value) + 1;
            for (const [key, node] of choices) {
                node.style.background = key === value ? "rgb(64, 64, 64)" : "";
                node.style.color = key === value ? "white" : "";
            }
            widget.submitButton.disabled = value == null;
            widget.submitButton.classList.toggle("disabledButton", value == null);
        };
        for (const value of "abcde") {
            const row = table.insertRow();
            const cell = Core.createCell(row, 0, null, "questionWidget-choiceLetter");
            const circle = Core.createDiv(cell, `questionWidget-choiceLetterCircle-3-${value}`, "questionWidget-choiceLetterCircle", value);
            const text = Core.createCell(row, 1, null, "questionWidget-choiceText", question[`choice${"abcde".indexOf(value) + 1}`]);
            choices.set(value, circle);
            circle.onclick = text.onclick = event => { Core.killEvent(event); if (!widget.answerSubmitted) select(value); };
        }
        const submitButton = Core.createDiv(root, null, "questionWidget-submitButton disabledButton", "Submit");
        widget = { question, element: root, submitButton, active: true, answerSubmitted: false,
            getStudentAnswer() { return { selectedChoice: question.selectedChoice }; } };
        select(null);
        window.addEventListener("keydown", event => {
            if (!widget.answerSubmitted && !window.__modalDialog && /^[a-e]$/i.test(event.key)) select(event.key.toLowerCase());
        });
        submitButton.onmousedown = event => {
            Core.killEvent(event);
            if (submitButton.disabled) return;
            widget.answerSubmitted = true;
            submitButton.disabled = true;
            submitButton.classList.add("disabledButton");
            APISync.submitReviewAnswer(question.id, widget.getStudentAnswer());
        };
    }
    window[lessonPage ? "studentLesson" : "studentReview"] = { taskId: 1, topicId: 2,
        step: { id: 3, question, questionWidget: widget } };
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "wheel", "keydown", "keyup", "focusin", "focusout", "change"]) {
        document.addEventListener(type, event => {
            const record = { type, target: event.target.id || event.target.className || event.target.tagName,
                key: event.key, ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey, trusted: event.isTrusted,
                before: question.selectedChoice };
            trace.push(record);
            setTimeout(() => { record.after = question.selectedChoice; }, 0);
        }, true);
    }
    document.addEventListener("copy", event => {
        trace.push({ type: "copy", text: document.getSelection().toString() });
        event.preventDefault(); // Never change the machine's clipboard during acceptance.
    });
    window.addEventListener("keydown", event => trace.push({ type: "window-keydown", key: event.key,
        ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey }));
    window.snapshotChoice = () => ({ value: question.selectedChoice,
        marked: [...root.querySelectorAll(".questionWidget-choiceLetterCircle")]
            .filter(node => node.style.backgroundColor && node.style.color).map(node => node.textContent),
        disabled: widget.submitButton.disabled, requests: structuredClone(window.requests) });
}

const html = `<!doctype html><style>
body { margin: 0; font: 18px sans-serif; min-height: 1700px; }
#step-3 { margin: 90px 120px; width: 480px; }
.questionWidget-choiceLetterCircle { border: 1px solid #aaa; border-radius: 100%; width: 30px; height: 30px; display: grid; place-items: center; cursor: pointer; }
.questionWidget-choiceText { padding: 9px; cursor: pointer; }
.questionWidget-submitButton { margin-top: 20px; background: #2680ab; color: white; border-radius: 16px; padding: 10px; width: 80px; cursor: pointer; text-align: center; }
.disabledButton { background: #aaa; }
</style><main id="step-3"><p id="statement">Choose one value.</p></main><script>${widgetSource.replace(/<\/script/gi, "<\\/script")}</script><script>(${setup.toString()})();</script>`;

async function run(context, page, name, extension, openBoard) {
    await context.route("https://**/*", route => [url, lesson].includes(route.request().url()) ?
        route.fulfill({ contentType: "text/html", body: html }) : route.abort());
    const results = [];
    async function cycle(key, expected, initial = 1, address = url) {
        await page.goto(address);
        if (extension) await page.waitForFunction(() => window[Symbol.for("AnnotationCapture.MathAcademy.keyboard")]);
        if (openBoard) await openBoard(address);
        const snapshot = () => page.evaluate(() => snapshotChoice());
        const read = async value => {
            const state = await snapshot();
            assert.equal(state.value, value, name + ": model");
            assert.deepEqual(state.marked, ["abcde"[value - 1]], name + ": DOM");
            assert.equal(state.disabled, false, name + ": submit enabled");
        };
        const option = page.locator(letter("abcde"[initial - 1]));
        const submit = page.locator(".questionWidget-submitButton");
        await option.click();
        await read(initial);
        for (const value of "bcde") await page.locator(letter(value)).hover();
        await page.mouse.wheel(0, 100);
        await page.mouse.wheel(0, -100);
        await submit.hover();
        await read(initial);
        const copyKey = process.platform === "darwin" ? "Meta+c" : "Control+c";
        const verifyCopy = !openBoard && key === copyKey;
        if (verifyCopy) await page.evaluate(() => {
            const range = document.createRange();
            range.selectNodeContents(document.getElementById("statement"));
            document.getSelection().removeAllRanges();
            document.getSelection().addRange(range);
        });
        if (key === "click-c") await page.locator(letter("c")).click();
        else if (key) await page.keyboard.press(key);
        await read(expected);
        if (verifyCopy) await page.waitForFunction(() => trace.some(event => event.type === "copy" && event.text === "Choose one value."));
        await submit.click();
        const state = await snapshot();
        assert.equal(state.disabled, true);
        assert.deepEqual(state.requests.map(answer => answer.selectedChoice), [expected]);
        const trialTrace = await page.evaluate(() => trace);
        // Once the question has left the answering state, its global keyboard
        // listener must not cause the extension to swallow browser shortcuts.
        await submit.evaluate(element => { element.style.display = "none"; });
        await page.evaluate(() => { trace.length = 0; });
        await page.keyboard.press("Control+c");
        assert.ok(await page.evaluate(() => trace.some(event => event.type === "window-keydown" && event.ctrl && event.key === "c")));
        results.push({ name: `${name} ${address.endsWith("/lesson") ? "lesson" : "review"}`,
            key: key || "pointer only", state, trace: trialTrace });
    }
    await cycle(null, 1);
    for (const key of ["Control+c", "Meta+c", "Alt+c"])
        await cycle(key, extension && !vulnerable ? 1 : 3);
    await cycle("Control+a", extension && !vulnerable ? 3 : 1, 3);
    await cycle("c", 3);
    await cycle("Shift+c", 3);
    await cycle("click-c", 3);
    await cycle("Control+c", extension && !vulnerable ? 1 : 3, 1, lesson);
    await cycle("click-c", 3, 1, lesson);
    await context.unroute("https://**/*");
    return results;
}

(async () => {
    const results = [];
    const plain = await chromium.launch({ headless: true, channel: "chromium", executablePath: process.env.ANNOTATION_TEST_BROWSER || undefined });
    try {
        const context = await plain.newContext({ viewport: { width: 1140, height: 790 } });
        results.push(...await run(context, await context.newPage(), "native", false));
    } finally { await plain.close(); }

    const { browser, dispose } = await openTestBoard({ width: 1140, height: 790 });
    try {
        const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker");
        const page = browser.pages()[0];
        await worker.evaluate(() => chrome.storage.local.set({ academyFocusMode: false,
            whiteboardPageClicks: true, whiteboardPageClickSite: "math-academy", whiteboardLanguage: "en" }));
        results.push(...await run(browser, page, "extension", true));
        results.push(...await run(browser, page, "full-page annotation", true, async address => {
            await page.locator("[data-annotation-board]").waitFor({ state: "attached" });
            assert.equal(await worker.evaluate(async url => {
                const [tab] = await chrome.tabs.query({ url });
                return chrome.tabs.sendMessage(tab.id, { board: "open", mode: "page" }, { frameId: 0 });
            }, address), true);
            await page.waitForFunction(selector => {
                const element = document.querySelector(selector);
                const rect = element.getBoundingClientRect();
                return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
            }, letter("a"));
        }));
    } finally { await dispose(); }
    if (process.env.ANNOTATION_CHOICE_TRACE) fs.writeFileSync(process.env.ANNOTATION_CHOICE_TRACE, JSON.stringify(results, null, 2));
    for (const { name, key, state } of results)
        console.log(`${name} | ${key} | ${state.marked[0]} | submitted=${state.requests[0].selectedChoice}`);
    console.log(`PASS ${results.length} trials (${source ? "local MA widgets" : "synthetic fixture"})`);
})().catch(error => { console.error(error); process.exitCode = 1; });
