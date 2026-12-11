// Run in an isolated browser profile. All exercise pages and submit handlers are fixtures.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const extension = path.resolve(process.env.ANNOTATION_EXTENSION_SOURCE || "browser");
const evidence = process.env.ANNOTATION_EVIDENCE;
const host = "https://www.mathacademy.com";
const channel = process.env.ANNOTATION_BROWSER_CHANNEL || "msedge";
const lesson = `
    <div id="step-old" hidden><input id="inactive"></div>
    <div id="step-1">
        <input id="left" value="12">
        <input id="disabled" disabled>
        <span id="math" class="mq-editable-field"><span class="mq-root-block"><span class="mq-cursor"></span></span>
            <span class="mq-textarea"><textarea id="math-input"></textarea></span></span>
        <textarea id="right">a
b</textarea>
    </div>
    <div id="submit" role="button" style="display:block;width:75px">Submit</div>
    <a id="unrelated" href="#elsewhere">Other action</a>
    <script>
        window.grades = 0;
        window.nativeKeyEvents = [];
        const button = document.querySelector('#submit');
        const math = document.querySelector('#math');
        const root = {};
        window.cursor = { parent: root };
        const field = { __controller: { root, cursor }, focus: () => document.querySelector('#math-input').focus() };
        window.MathQuill = { getInterface: () => element => element === math ? field : null };
        window.studentLesson = { step: { id: 1, questionWidget: { submitButton: button } } };
        button.onclick = () => { window.grades++; };
        for (const type of ['keydown', 'keyup']) document.addEventListener(type, event => {
            if (event.key === 'Enter' && !event.ctrlKey && !event.shiftKey &&
                (event.target === document.body || event.target.closest('#step-1,#submit'))) {
                window.nativeKeyEvents.push(type);
                if (type === 'keydown') button.click();
            }
        });
    </script>`;

async function main() {
    assert.ok(evidence && path.isAbsolute(evidence), "Set ANNOTATION_EVIDENCE to an absolute output directory");
    fs.mkdirSync(evidence, { recursive: true });
    const profile = fs.mkdtempSync(path.join(evidence, "keyboard-"));
    const context = await chromium.launchPersistentContext(profile, {
        channel, headless: true,
        args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
    });
    try {
        await context.route("https://**/*", route => {
            if (route.request().url() === host + "/tasks/1/lesson")
                return route.fulfill({ contentType: "text/html", body: lesson });
            if (route.request().url() === host + "/tasks/1/tests/9")
                return route.fulfill({contentType:"text/html", body: `
                    <div id="question-1"><input id="q1"><input id="q2"></div>
                    <button id="whole">Submit Test</button>
                    <script>
                        window.grades = 0;
                        const submit = document.querySelector('#whole');
                        submit.onclick = () => { window.grades++; };
                        window.test = {question:{id:1,format:'FR'}, questionDiv:document.querySelector('#question-1'),
                            test:{submitted:false}, calcSecondsRemaining:()=>30, submitTestButton:submit};
                    </script>`});
            return route.abort();
        });
        const page = context.pages()[0];
        await page.goto(host + "/tasks/1/lesson");
        const installed = () => page.waitForFunction(() =>
            window[Symbol.for("AnnotationCapture.MathAcademy.keyboard")] === true);
        await installed();
        const active = expected => page.waitForFunction(id => document.activeElement.id === id, expected);
        const grades = () => page.evaluate(() => window.grades);
        const key = key => page.keyboard.press(key);

        await page.locator("#left").focus();
        await page.locator("#left").evaluate(el => el.setSelectionRange(1, 1));
        await key("ArrowRight");
        await active("left");
        assert.equal(await page.locator("#left").evaluate(el => el.selectionStart), 2);
        await key("ArrowRight");
        await active("math-input");
        await page.evaluate(() => { window.cursor[1] = { downInto: {} }; });
        await key("ArrowDown");
        await active("math-input");
        await page.evaluate(() => { delete window.cursor[1]; });
        await key("ArrowDown");
        await active("right");
        await page.locator("#right").evaluate(el => el.setSelectionRange(2, 2));
        await key("ArrowUp");
        await active("right");
        await key("ArrowUp");
        await active("math-input");
        await key("ArrowLeft");
        await active("left");
        await key("ArrowDown");
        await active("math-input");
        await key("ArrowRight");
        await active("right");
        assert.equal(await page.locator("#left").inputValue(), "12");

        await page.keyboard.down("Enter");
        await active("submit");
        assert.equal(await page.locator("#submit").evaluate(el => el.matches(":focus-visible")), true);
        await page.keyboard.down("Enter");
        await page.keyboard.up("Enter");
        assert.equal(await grades(), 0);
        await key("Enter");
        assert.equal(await grades(), 1);
        assert.deepEqual(await page.evaluate(() => window.nativeKeyEvents), []);

        await page.locator("#left").focus();
        await key("Enter");
        await page.evaluate(() => { window.studentLesson.step = { ...window.studentLesson.step }; });
        await key("Enter");
        assert.equal(await grades(), 1);
        await key("Enter");
        assert.equal(await grades(), 2);
        await page.locator("#left").focus();
        await key("Enter");
        await page.locator("#unrelated").focus();
        await key("Enter");
        await page.locator("#left").focus();
        await page.locator("#submit").evaluate(el => el.classList.add("disabledButton"));
        await key("Enter");
        await active("left");
        assert.equal(await grades(), 2);
        await page.locator("#submit").evaluate(el => el.classList.remove("disabledButton"));
        await page.locator("#left").evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: false })));
        await active("left");

        await page.goto(host + "/tasks/1/tests/9");
        await installed();
        await page.locator("#q1").focus();
        await key("ArrowDown");
        await active("q2");
        await key("Enter");
        await key("Enter");
        await active("q2");
        assert.equal(await grades(), 0);
        console.log(`${channel} verified: caret boundaries, four arrows, two separate Enter presses, disabled and stale submit, and quiz isolation`);
    } finally {
        await context.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
