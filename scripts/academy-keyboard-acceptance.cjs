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

// The site's bottom navigation controls remain the source of truth for switching blocks.
const reading = `
    <section id="step-101"><div id="stepContinueButton-101" role="button">Continue</div></section>
    <section id="step-102"><input id="first"><input id="second">
        <div id="submit" role="button">Submit</div><button id="continueButton-102" hidden>Continue</button>
    </section>
    <section id="step-103"><button id="continueButton-103">Continue</button></section>
    <section id="step-104">Locked</section>
    <footer>
        <div id="stepButton-1" role="button">1</div><div id="stepButton-2" role="button">2</div>
        <div id="stepButton-3" role="button">3</div><div id="stepButton-4" class="disabledButton" role="button">4</div>
    </footer>
    <input id="other-input"><select id="selection"><option>A</option><option>B</option></select>
    <div id="editor" contenteditable="true">editable</div><a id="other-action" href="#other">Other</a>
    <dialog id="dialog"><button>Close</button></dialog>
    <script>
        window.grades = 0;
        window.navigation = [];
        window.continues = [];
        window.nativeKeys = [];
        const byId = id => document.getElementById(id);
        const submit = byId('submit');
        const answerContinue = byId('continueButton-102');
        const answer = { submitButton: submit, answerSubmitted: false };
        const steps = [101, 102, 103, 104].map((id, i) => ({ id, number: i + 1, unlocked: i < 3 }));
        steps[1].questionWidget = answer;
        steps[1].question = { id: 10 };
        const activity = { steps, step: steps[0], currentStepNumber: 1 };
        window.fixtureActivity = activity;
        if (location.pathname.endsWith('/review')) {
            window.studentReview = activity;
            answerContinue.id = 'continueButton';
            document.body.append(answerContinue);
        } else if (location.pathname.includes('/multisteps/')) {
            window.studentMultistep = activity;
            steps.forEach(step => { byId('step-' + step.id).id = 'step-' + step.number; });
        } else window.studentLesson = activity;
        function selectStep(number) {
            activity.currentStepNumber = number;
            activity.step = steps[number - 1];
            window.navigation.push(number);
        }
        for (let i = 1; i <= 4; i++) byId('stepButton-' + i).onclick = () => selectStep(i);
        byId('stepContinueButton-101').onmousedown = () => { window.continues.push(1); selectStep(2); };
        answerContinue.onclick = () => { window.continues.push(2); answerContinue.hidden = true; selectStep(3); };
        byId('continueButton-103').onclick = () => { window.continues.push(3); };
        submit.onclick = () => { window.grades++; answer.answerSubmitted = true; answerContinue.hidden = false; };
        for (const type of ['keydown', 'keyup']) document.addEventListener(type, event => {
            if (event.key === 'Enter') window.nativeKeys.push(type);
        });
    </script>`;

async function main() {
    assert.ok(evidence && path.isAbsolute(evidence), "Set ANNOTATION_EVIDENCE to an absolute output directory");
    fs.mkdirSync(evidence, { recursive: true });
    const profile = fs.mkdtempSync(path.join(evidence, "keyboard-"));
    const context = await chromium.launchPersistentContext(profile, {
        ...(process.env.ANNOTATION_BROWSER_EXE
            ? { executablePath: process.env.ANNOTATION_BROWSER_EXE }
            : { channel }),
        headless: true,
        args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
    });
    try {
        await context.route("https://**/*", route => {
            if (route.request().url() === host + "/tasks/1/lesson")
                return route.fulfill({ contentType: "text/html", body: lesson });
            if (["/tasks/2/lesson", "/tasks/2/review", "/tasks/2/multisteps/9"].some(path => route.request().url() === host + path))
                return route.fulfill({ contentType: "text/html", body: reading });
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

        for (const taskPath of ["/tasks/2/lesson", "/tasks/2/review", "/tasks/2/multisteps/9"]) {
            await page.goto(host + taskPath);
            await installed();
            const block = () => page.evaluate(() => window.fixtureActivity.currentStepNumber);
            const continued = () => page.evaluate(() => window.continues);
            const blur = () => page.evaluate(() => document.activeElement.blur());
            await key("ArrowRight");
            assert.equal(await block(), 2);
            await key("ArrowDown");
            assert.equal(await block(), 3);
            await key("ArrowRight"); // Locked next block.
            assert.equal(await block(), 3);
            await key("ArrowLeft");
            assert.equal(await block(), 2);
            await key("ArrowUp");
            assert.equal(await block(), 1);
            await key("ArrowUp");
            assert.equal(await block(), 1);
            assert.deepEqual(await page.evaluate(() => window.navigation), [2, 3, 2, 1]);

            for (const id of ["other-input", "selection", "editor", "other-action"]) {
                await page.locator("#" + id).focus();
                await key("ArrowRight");
                assert.equal(await block(), 1);
            }
            await blur();
            await page.evaluate(() => document.querySelector('#dialog').showModal());
            await key("ArrowRight");
            assert.equal(await block(), 1);
            await page.evaluate(() => document.querySelector('#dialog').close());
            await blur();
            await page.keyboard.down("Enter");
            assert.equal(await block(), 2);
            assert.deepEqual(await continued(), [1]);
            await page.keyboard.down("Enter");
            await page.keyboard.up("Enter");
            assert.deepEqual(await continued(), [1]);
            assert.equal(await grades(), 0);
            assert.deepEqual(await page.evaluate(() => window.nativeKeys), []);

            await page.locator("#first").focus();
            await key("ArrowRight");
            await active("second");
            await key("ArrowDown"); // Do not leave the last answer field.
            await active("second");
            assert.equal(await block(), 2);
            await key("Enter");
            await active("submit");
            assert.equal(await grades(), 0);
            await key("ArrowUp"); // Navigate away from the armed Submit.
            assert.equal(await block(), 1);
            await key("ArrowRight");
            assert.equal(await block(), 2);
            await key("Enter");
            await active("submit");
            assert.equal(await grades(), 0);
            await key("Enter");
            assert.equal(await grades(), 1);
            await key("Enter"); // The same focused Submit was replaced by Continue.
            assert.deepEqual(await continued(), [1, 2]);
            assert.equal(await block(), 3);
            await blur();
            await page.locator("#continueButton-103").evaluate(el => el.disabled = true);
            await key("Enter");
            assert.deepEqual(await continued(), [1, 2]);
            await page.locator("#continueButton-103").evaluate(el => el.disabled = false);
            await key("Enter");
            assert.deepEqual(await continued(), [1, 2, 3]);
            assert.equal(await grades(), 1);
        }

        await page.goto(host + "/tasks/1/tests/9");
        await installed();
        await page.locator("#q1").focus();
        await key("ArrowDown");
        await active("q2");
        await key("Enter");
        await key("Enter");
        await active("q2");
        assert.equal(await grades(), 0);
        console.log(`${channel} verified: caret boundaries, four arrows, two separate Enter presses, disabled and stale submit, single Enter Continue, native block navigation, and quiz isolation`);
    } finally {
        await context.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
