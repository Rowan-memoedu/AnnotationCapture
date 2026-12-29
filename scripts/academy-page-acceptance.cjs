// Browser regression for the public DOM and the lesson's pending-answer interface.
const assert = require("node:assert/strict");
const { chromium } = require("./acceptance-chromium.cjs");

(async () => {
    const { academyQuestion } = await import(
        "../browser/math-academy/question.mjs"
    );
    const browser = await chromium.launch({
        ...(process.env.ANNOTATION_BROWSER_EXE
            ? { executablePath: process.env.ANNOTATION_BROWSER_EXE }
            : { channel: "chromium" }),
        headless: true,
    });
    try {
        const page = await browser.newPage();
        await page.setContent(
            '<div id="step-old"><input value="old"></div><div id="step-current">Vertical [[label]]: <input> Horizontal: <input type="number" value="0"> Units: <input><span hidden>hidden feedback</span><button disabled>Submit</button></div>',
        );
        await page.addScriptTag({
            content: `window.academyQuestion = ${academyQuestion.toString()}`,
        });
        await page.evaluate(() => {
            const inputs = Array.from(
                document.querySelectorAll("#step-current input"),
            );
            const submitButton = document.querySelector("button");
            window.clicks = 0;
            submitButton.onclick = () => {
                window.clicks++;
            };
            window.studentLesson = {
                step: {
                    id: "current",
                    questionWidget: {
                        submitButton,
                        answerSubmitted: false,
                        getStudentAnswer: () => {
                            const values = inputs.map((i) => i.value);
                            while (values.at(-1) === "") values.pop();
                            return {
                                freeResponseAnswers:
                                    window.reportOverride ?? (window.compactAnswers ? values.filter(Boolean) : values),
                            };
                        },
                    },
                },
            };
        });
        const initial = await page.evaluate(() => window.academyQuestion());
        assert.ok(initial.snapshot, initial.error);
        assert.ok(
            !initial.snapshot.context.question.includes("hidden feedback"),
        );
        const read = () =>
            page
                .locator("input")
                .evaluateAll((els) => els.map((el) => el.value));
        const fill = (answers, snapshot = initial.snapshot, detailed = false, options = {}) =>
            page.evaluate(
                ([s, a, receipt, flags]) => window.academyQuestion(s, a, receipt, flags),
                [snapshot, answers, detailed, options],
            );
        for (const ids of [["s1"], ["s1", "s1"], ["s2", "s3"], ["s1", "s4"]]) {
            assert.ok(
                (await fill(ids.map((id) => ({ id, value: "7" })))).error,
            );
            assert.deepEqual(await read(), ["old", "", "0", ""]);
        }
        const answers = [
            { id: "s3", value: "cm" },
            { id: "s1", value: "7" },
        ];
        assert.match((await fill(answers, initial.snapshot, true, { until: Date.now() - 1 })).error, /已过期/);
        assert.deepEqual(await read(), ["old", "", "0", ""]);
        await page.locator("#step-current input").first().fill("user edit");
        assert.ok((await fill(answers)).error);
        assert.deepEqual(await read(), ["old", "user edit", "0", ""]);
        await page.locator("#step-current input").first().fill("");
        const other = { ...initial.snapshot, step: "other" };
        assert.ok((await fill(answers, other)).error);
        const receipt = await fill(answers, initial.snapshot, true);
        assert.equal(receipt.filled, 2);
        assert.deepEqual(receipt.readback, [{id:"s1",value:"7"},{id:"s3",value:"cm"}]);
        for (const part of ["prepareMs","writeMs","confirmMs"]) assert.ok(Number.isFinite(receipt.timings[part]) && receipt.timings[part]>=0);
        assert.ok(receipt.timings.confirmMs < 150, JSON.stringify(receipt.timings));
        assert.equal(await page.locator("button").isDisabled(), true);
        assert.deepEqual(await read(), ["old", "7", "0", "cm"]);
        assert.ok((await fill(answers)).error);

        const partial = { partial: true };
        const bind = () => page.evaluate(() => window.academyQuestion(null, [], false, { partial: true }));
        const occupied = await bind();
        assert.ok(occupied.snapshot, occupied.error);
        assert.deepEqual(occupied.fieldBoxes.map(box => box.id), ["s1", "s2", "s3"]);
        await page.locator("#step-current input").last().fill("");
        await page.evaluate(() => {
            document.querySelector("#step-current input").value = "";
            window.compactAnswers = true;
        });
        const compact = await bind();
        assert.ok(compact.snapshot, compact.error);
        const update = [{ id: "s2", value: "8" }, { id: "s3", value: "ft" }];
        assert.deepEqual(await fill(update, compact.snapshot, true, partial), { conflicts: ["s2"] });
        assert.deepEqual(await read(), ["old", "", "0", ""]);
        const ordinary = [{ id: "s2", value: "0" }, { id: "s3", value: "cm" }];
        assert.equal((await fill(ordinary, compact.snapshot, true, partial)).filled, 2);
        assert.deepEqual(await read(), ["old", "", "0", "cm"]);
        assert.match((await fill(update, compact.snapshot, true, { ...partial, overwriteIds: ["s2"] })).error, /发生了变化/);
        await page.locator("#step-current input").last().fill("");
        const beforeOverwrite = await bind();
        await page.evaluate(() => {
            document.querySelectorAll("#step-current input")[1].oninput = () => { window.reportOverride = ["0"]; };
        });
        const permitted = { ...partial, overwriteIds: ["s2"] };
        assert.match((await fill(update, beforeOverwrite.snapshot, true, permitted)).error, /未确认/);
        assert.deepEqual(await read(), ["old", "", "0", ""]);
        await page.evaluate(() => {
            document.querySelectorAll("#step-current input")[1].oninput = null;
            delete window.reportOverride;
        });
        assert.equal((await fill(update, beforeOverwrite.snapshot, true, permitted)).filled, 2);
        assert.deepEqual(await read(), ["old", "", "8", "ft"]);
        const beforeInvalid = await bind();
        assert.match((await fill([{ id: "s2", value: "invalid" }], beforeInvalid.snapshot, true, permitted)).error, /未确认/);
        assert.deepEqual(await read(), ["old", "", "8", "ft"]);
        assert.equal(await page.evaluate(() => window.clicks), 0);
        await page.evaluate(() => { delete window.compactAnswers; });
        await page.evaluate(() => {
            window.reportOverride = [];
        });
        assert.ok((await page.evaluate(() => window.academyQuestion())).error);
        for (const input of await page.locator("#step-current input").all())
            await input.fill("");
        const empty = await page.evaluate(() => window.academyQuestion());
        assert.deepEqual(
            empty.snapshot?.context.fields.map((field) => field.current),
            ["", "", ""],
        );
        await page.evaluate(() => {
            window.reportOverride = ["", "", "", ""];
        });
        assert.ok((await page.evaluate(() => window.academyQuestion())).error);
        await page.evaluate(() => {
            delete window.reportOverride;
        });
        const delayed = await page.evaluate(async (snapshot) => {
            const root = document.querySelector("#step-current");
            const inputs = [...root.querySelectorAll("input")];
            const answers = ["2", "4", "m"];
            // Simulate a relayout and delayed acceptance in the site's answer model.
            window.reportOverride = [];
            inputs[0].oninput = () => { root.hidden = true; };
            const waiting = window.academyQuestion(
                snapshot,
                answers.map((value, index) => ({ id: `s${index + 1}`, value })),
                true,
            );
            const writtenWhileUnconfirmed = inputs.map(input => input.value);
            await new Promise(resolve => setTimeout(resolve, 80));
            window.reportOverride = answers;
            root.hidden = false;
            return { writtenWhileUnconfirmed, receipt: await waiting };
        }, empty.snapshot);
        assert.deepEqual(delayed.writtenWhileUnconfirmed, ["2", "4", "m"]);
        assert.equal(delayed.receipt.filled, 3);
        assert.ok(delayed.receipt.timings.confirmMs >= 50);
        await page.evaluate(() => {
            delete window.reportOverride;
            const inputs = document.querySelectorAll("#step-current input");
            inputs[0].oninput = null;
            for (const input of inputs) input.value = "";
        });
        const switched = await page.evaluate(async (snapshot) => {
            const lesson = window.studentLesson;
            const originalStep = lesson.step;
            const next = document.createElement("div");
            next.id = "step-next";
            next.innerHTML = "<input>";
            document.body.append(next);
            window.reportOverride = [];
            try {
                const waiting = window.academyQuestion(
                    snapshot,
                    ["2", "4", "m"].map((value, i) => ({ id: `s${i + 1}`, value })),
                    true,
                );
                lesson.step = { id: "next" };
                return { receipt: await waiting, next: next.querySelector("input").value };
            } finally {
                lesson.step = originalStep;
                delete window.reportOverride;
                next.remove();
                for (const input of document.querySelectorAll("#step-current input"))
                    input.value = "";
            }
        }, empty.snapshot);
        assert.match(switched.receipt.error, /填写期间网页已换题/);
        assert.equal(switched.next, "");
        assert.deepEqual(
            await fill(
                [
                    { id: "s1", value: "2" },
                    { id: "s2", value: "4" },
                    { id: "s3", value: "m" },
                ],
                empty.snapshot,
            ),
            { filled: 3 },
        );
        assert.equal(await page.evaluate(() => window.clicks), 0);
        await page.setContent(
            `<div id="step-review">Choose a value
                <table class="questionWidget-choicesTable">
                    <tr><td><div class="questionWidget-choiceLetterCircle" id="choice-a">a</div></td><td>7</td></tr>
                    <tr><td><div class="questionWidget-choiceLetterCircle" id="choice-b">b</div></td><td>12</td></tr>
                </table><button id="submit" disabled>Submit</button>
            </div>`,
        );
        await page.addScriptTag({
            content: `window.academyQuestion = ${academyQuestion.toString()}`,
        });
        await page.evaluate(() => {
            window.studentLesson = undefined;
            const submitButton = document.querySelector("#submit");
            let selectedChoice;
            const codes = { a: 11, b: 27 };
            const widget = {
                submitButton,
                getSelectedChoice: (letter) => codes[letter],
                getStudentAnswer: () => ({ selectedChoice }),
            };
            window.studentReview = {
                step: { id: "review", questionWidget: widget },
            };
            for (const el of document.querySelectorAll(".questionWidget-choiceLetterCircle")) {
                el.onclick = () => {
                    selectedChoice = codes[el.textContent];
                    queueMicrotask(() => { submitButton.disabled = false; });
                };
            }
            window.reviewGraded = 0;
            submitButton.onclick = () => { window.reviewGraded++; };
        });
        const review = await page.evaluate(() => window.academyQuestion());
        assert.deepEqual(review.snapshot?.context.fields[0].options, ["a", "b"]);
        assert.deepEqual(review.snapshot.context.fields[0].optionLabels, ["7", "12"]);
        assert.ok(review.snapshot.context.question.includes("<cell>b</cell><cell>12</cell>"));
        assert.deepEqual(
            await fill([{ id: "s1", value: "b" }], review.snapshot),
            { filled: 1 },
        );
        assert.deepEqual(await page.evaluate(() => ({
            selected: window.studentReview.step.questionWidget.getStudentAnswer().selectedChoice,
            graded: window.reviewGraded,
        })), { selected: 27, graded: 0 });
        const chosen = await bind();
        const choiceReplacement = [{ id: "s1", value: "a" }];
        assert.deepEqual(await fill(choiceReplacement, chosen.snapshot, true, partial), { conflicts: ["s1"] });
        assert.equal((await fill(choiceReplacement, chosen.snapshot, true, { ...partial, overwriteIds: ["s1"] })).filled, 1);
        assert.equal(await page.evaluate(() => window.reviewGraded), 0);
        await page.setContent('<div id="step-dropdown">Range <div id="lower"><span></span></div> to <div id="upper"><span></span></div><button disabled>Submit</button></div>');
        await page.addScriptTag({ content: `window.academyQuestion = ${academyQuestion.toString()}` });
        await page.evaluate(() => {
            const button = document.querySelector("button");
            button.onclick = () => { window.dropdownGraded++; };
            window.dropdownGraded = 0;
            const selects = ["lower", "upper"].map((id, i) => {
                const element = document.getElementById(id);
                const frame = element.firstElementChild;
                frame.style.cssText = "display:inline-block;width:50px;height:20px";
                const labels = i ? ["$2.75$", "$3.00$"] : ["$1.00$", "$1.73$"];
                const select = {
                    element, frame, config: { id, options: labels }, selected: -1, locked: false,
                    getSelectedIndex() { return this.selected; },
                    reset() { this.selected = -1; this.frame.textContent = ""; },
                    onSelect() { button.disabled = selects.some(control => control.selected === -1); },
                    options: labels.map((label, index) => {
                        const option = document.createElement("div");
                        option.index = index;
                        option.hidden = true;
                        option.textContent = label;
                        option.onmousedown = () => { select.selected = index; frame.textContent = label; select.onSelect(); };
                        element.appendChild(option);
                        return option;
                    }),
                };
                return select;
            });
            window.dropdowns = selects;
            window.studentLesson = { step: { id: "dropdown", questionWidget: {
                body: { selects }, submitButton: button,
                getStudentAnswer() {
                    if (window.dynamicDropdown) return { inputAnswers: selects.map(s => ({ inputId: s.config.id, selectedIndex: s.selected })) };
                    return { selectedOptions: window.disagreeDropdown ? [] : selects.map(s => s.selected).filter(i => i !== -1) };
                },
            } } };
        });
        const dropdownFlags = { partial: true, dropdown: true };
        const bindDropdown = () => page.evaluate(flags => window.academyQuestion(null, [], false, flags), dropdownFlags);
        const dropdown = await bindDropdown();
        assert.ok(dropdown.snapshot, dropdown.error);
        assert.equal(dropdown.snapshot.context.fields[0].format, "dropdown");
        assert.deepEqual(dropdown.snapshot.context.fields[0].optionLabels, ["$1.00$", "$1.73$"]);
        assert.deepEqual(dropdown.fieldBoxes.map(box => box.width), [50, 50]);
        const targets = [{id:"s1",value:"o2"},{id:"s2",value:"o1"}];
        await page.evaluate(() => { window.dropdowns[0].config.options[0] = "$9.00$"; });
        assert.match((await fill(targets, dropdown.snapshot, true, dropdownFlags)).error, /发生了变化/);
        await page.evaluate(() => { window.dropdowns[0].config.options[0] = "$1.00$"; window.disagreeDropdown = true; });
        assert.match((await fill(targets, dropdown.snapshot, true, dropdownFlags)).error, /未确认/);
        assert.deepEqual(await page.evaluate(() => window.dropdowns.map(s => s.getSelectedIndex())), [-1,-1]);
        await page.evaluate(() => { window.disagreeDropdown = false; window.dynamicDropdown = true; });
        const dynamic = await bindDropdown();
        assert.equal((await fill(targets, dynamic.snapshot, true, dropdownFlags)).filled, 2);
        assert.deepEqual(await page.evaluate(() => window.dropdowns.map(s => s.getSelectedIndex())), [1,0]);
        const bothChosen = await bindDropdown();
        assert.deepEqual(await fill([{id:"s1",value:"o1"}], bothChosen.snapshot, true, dropdownFlags), {conflicts:["s1"]});
        assert.equal(await page.evaluate(() => window.dropdownGraded), 0);
        await page.route("https://mathacademy.com/tasks/test/multisteps/1", route => route.fulfill({
            contentType: "text/html",
            body: '<style>.mq-editable-field { min-width:24px; min-height:20px }</style><div id="step-1">Shared exercise information</div><div id="step-3" style="display:grid;grid-template-columns:80px 80px"><span class="mq-editable-field" style="grid-area:2/2"></span><span class="mq-editable-field" style="grid-area:1/1"></span><span class="mq-editable-field" style="grid-area:2/1"></span><div class="submitButton disabledButton">Submit</div></div>',
        }));
        await page.goto("https://mathacademy.com/tasks/test/multisteps/1");
        await page.addScriptTag({ content: 'window.academyQuestion = ' + academyQuestion.toString() });
        await page.evaluate(() => {
            const nodes = [...document.querySelectorAll(".mq-editable-field")];
            const fields = new Map();
            function field(el) {
                if (!fields.has(el)) fields.set(el, {
                    el: () => el,
                    latex: (value) => value === undefined ? el.textContent : el.textContent = value,
                    revert() {},
                });
                return fields.get(el);
            }
            window.probes = 0;
            field.MathField = el => { window.probes++; return field(el); };
            window.MathQuill = { getInterface: () => field };
            const editors = nodes.map(el => ({
                mathField: field(el), getLatex: () => el.textContent, cleanLatex: s => s,
                setLatex: s => field(el).latex(s),
                checkForChange() {
                    const ready = nodes.every(n => n.textContent);
                    document.querySelector(".submitButton").classList.toggle("disabledButton", !ready);
                    setTimeout(() => { window.studentMultistep.submitButtonEnabled = ready; }, 10);
                },
            }));
            window.studentMultistep = {
                step: { number: 3, question: { id: 71, format: "FR", freeResponseEditors: editors }},
                getFreeResponseAnswers: q => q.freeResponseEditors.map(e => e.getLatex(true)),
            };
        });
        const multi = await page.evaluate(() => academyQuestion());
        assert.ok(multi.snapshot, multi.error);
        assert.ok(multi.fillContext.question.includes("Shared exercise information"));
        const centers = JSON.parse(multi.fillContext.question.match(/common scale: (.*?)\. Separate/)[1]);
        assert.ok(centers[0][1] > centers[1][1] && centers[0][2] > centers[1][2]);
        assert.deepEqual(multi.fieldBoxes.map(b=>b.id), ["s1","s2","s3"]);
        assert.ok(multi.fieldBoxes.every(b=>b.width>0 && b.height>0));
        const multiAnswers = [{ id:"s1", value:"8" },{ id:"s2", value:"5" },{ id:"s3", value:"8" }];
        const multiReceipt = await fill([...multiAnswers].reverse(), multi.snapshot, true);
        assert.equal(multiReceipt.filled, 3);
        assert.deepEqual(multiReceipt.readback, multiAnswers);
        assert.equal(await page.evaluate(() => window.probes), 1);
        assert.deepEqual(await page.evaluate(() => studentMultistep.getFreeResponseAnswers(studentMultistep.step.question)), ["8","5","8"]);

        // A scroll cursor on the shared prompt is not necessarily the answering step.
        await page.addScriptTag({ content: "class Node {}" });
        await page.evaluate(() => {
            const activity = window.studentMultistep;
            const intro = { number: 1 };
            const step = activity.step;
            const root = document.getElementById("step-3");
            const question = step.question;
            const editors = question.freeResponseEditors;
            delete question.freeResponseEditors;
            editors.forEach(editor => editor.setLatex(""));
            const submitButton = root.querySelector(".submitButton");
            submitButton.classList.add("questionWidget-submitButton");
            window.grades = 0;
            submitButton.onmousedown = () => { grades++; };
            root.classList.add("questionWidget");
            root.prepend("Find the radius");
            step.unlocked = true;
            step.questionWidget = {
                element: root, question, submitButton,
                freeResponseParser: { editors },
                getStudentAnswer: () => ({ freeResponseAnswers: editors.map(e => e.getLatex(true)).filter(Boolean) }),
            };
            document.querySelector("#step-1").innerHTML =
                '<span class="mjpage"><svg><title>g(x)</title></svg></span> given by <mjx-container aria-label="x^2"></mjx-container>';
            activity.steps = [intro, step, { number: 4, unlocked: false, question: { id: 72 } }];
            activity.step = intro;
            delete activity.getFreeResponseAnswers;
        });
        const modern = await bind();
        assert.ok(modern.snapshot, modern.error);
        assert.match(modern.snapshot.context.question, /\$g\(x\)\$ given by \$x\^2\$\s+Find the radius/);
        assert.equal(modern.snapshot.step, "3/71");
        assert.equal(modern.fieldBoxes.length, 3);
        await page.evaluate(() => {
            const other = document.createElement("div");
            other.id = "step-4";
            other.innerHTML = "<input>";
            document.body.appendChild(other);
            studentMultistep.steps[2].unlocked = true;
        });
        assert.ok((await bind()).error);
        assert.ok((await fill(multiAnswers, modern.snapshot)).error);
        await page.evaluate(() => {
            document.querySelector("#step-4").hidden = true;
            studentMultistep.steps[1].question.answer = {};
        });
        assert.ok((await bind()).error);
        await page.evaluate(() => {
            delete studentMultistep.steps[1].question.answer;
            studentMultistep.steps[1].unlocked = false;
        });
        assert.ok((await bind()).error);
        await page.evaluate(() => {
            studentMultistep.steps[1].unlocked = true;
            studentMultistep.step = studentMultistep.steps[1];
            document.querySelector("title").textContent = "changed";
        });
        assert.match((await fill(multiAnswers, modern.snapshot)).error, /发生了变化/);
        await page.evaluate(() => { document.querySelector("title").textContent = "g(x)"; });
        assert.deepEqual((await fill(multiAnswers, modern.snapshot, true)).readback, multiAnswers);
        assert.equal(await page.evaluate(() => grades), 0);
        await page.evaluate(() => {
            academyQuestion(null, [], false, { keyboard: true });
            const step = studentMultistep.step;
            step.questionWidget.submitButton.classList.remove("disabledButton");
        });
        await page.keyboard.press("Enter");
        assert.equal(await page.evaluate(() => grades), 0);
        await page.keyboard.press("Enter");
        assert.equal(await page.evaluate(() => grades), 1);

        await page.evaluate(() => {
            const step = studentMultistep.step;
            const widget = step.questionWidget;
            const el = document.createElement("div");
            el.className = "questionWidget-codeEditor";
            el.style.height = "32px";
            widget.element.replaceChildren("Expression", el, widget.submitButton);
            step.question.format = "CO";
            widget.ide = { codeEditor: {
                container: el, getReadOnly: () => false,
                getValue: () => el.textContent, setValue: value => { el.textContent = value; },
            } };
            widget.getStudentAnswer = () => ({ code: el.textContent });
        });
        const code = await bind();
        assert.equal(code.snapshot?.context.fields[0].format, "text", code.error);
        const line = [{ id: "s1", value: "x + 2" }];
        assert.deepEqual((await fill(line, code.snapshot, true)).readback, line);
        assert.equal(await page.evaluate(() => grades), 1);

        const quizUrl = "https://mathacademy.com/tasks/42/tests/9";
        await page.route(quizUrl, route => route.fulfill({
            contentType: "text/html",
            body: `<style>.mq-editable-field { display: inline-block; min-width: 24px; min-height: 20px }</style>
                <div id="question-71" class="question">First <span class="mq-editable-field"></span>
                    Second <span class="mq-editable-field">5</span> Third <span class="mq-editable-field"></span></div>
                <div id="question-72" class="question" hidden>Choose a value
                    <div><span class="choiceLetterCircle" letter="a" id="question-72-choiceA">A</span> 2</div>
                    <div><span class="choiceLetterCircle" letter="b" id="question-72-choiceB">B</span> 3</div>
                </div>
                <div id="submitTestButton" class="disabledButton">Submit Test</div>`,
        }));
        await page.goto(quizUrl);
        await page.addScriptTag({ content: 'window.academyQuestion = ' + academyQuestion.toString() });
        await page.evaluate(() => {
            const submitTestButton = document.querySelector("#submitTestButton");
            const formulaRoot = document.querySelector("#question-71");
            const choiceRoot = document.querySelector("#question-72");
            let save;
            const field = el => ({
                el: () => el,
                latex: value => value === undefined ? el.textContent : el.textContent = value,
                revert() {},
            });
            field.MathField = field;
            window.MathQuill = { getInterface: () => field };
            const editors = [...formulaRoot.querySelectorAll(".mq-editable-field")].map(el => ({
                mathField: field(el),
                setLatex(value) {
                    el.textContent = value;
                    clearTimeout(save);
                    save = setTimeout(() => {
                        formula.freeResponseAnswers = formula.freeResponseParser.getEnteredAnswers();
                    }, 20);
                },
            }));
            const formula = {
                id: 71, format: "FR", freeResponseAnswers: ["5"],
                freeResponseParser: { editors, getEnteredAnswers: () => editors.map(e => e.mathField.latex()).filter(Boolean) },
            };
            const choice = { id: 72, format: "MC", selectedChoice: null };
            for (const node of choiceRoot.querySelectorAll(".choiceLetterCircle")) {
                node.addEventListener("mousedown", event => {
                    event.stopPropagation();
                    choice.selectedChoice = "abcde".indexOf(node.getAttribute("letter")) + 1;
                });
            }
            window.quizGrades = 0;
            submitTestButton.onclick = () => { window.quizGrades++; };
            window.quizSeconds = 60;
            window.test = { testId: 9, test: { submitted: false }, calcSecondsRemaining: () => window.quizSeconds, submitTestButton };
            window.showQuizQuestion = showChoice => {
                formulaRoot.hidden = showChoice;
                choiceRoot.hidden = !showChoice;
                window.test.question = showChoice ? choice : formula;
                window.test.questionDiv = showChoice ? choiceRoot : formulaRoot;
            };
            window.showQuizQuestion(false);
        });
        const formula = await page.evaluate(() => academyQuestion());
        assert.ok(formula.snapshot, formula.error);
        assert.equal(formula.snapshot.step, "test/9/71");
        assert.deepEqual(formula.snapshot.context.fields.map(f => f.current), ["", "5", ""]);
        assert.deepEqual(formula.fieldBoxes.map(b => b.id), ["s1", "s3"]);
        const quizAnswers = [{ id: "s1", value: "2" }, { id: "s3", value: "8" }];
        await page.evaluate(() => window.showQuizQuestion(true));
        assert.match((await fill(quizAnswers, formula.snapshot)).error, /发生了变化/);
        const choice = await page.evaluate(() => academyQuestion());
        assert.ok(choice.snapshot, choice.error);
        assert.deepEqual(choice.snapshot.context.fields[0].options, ["a", "b"]);
        assert.deepEqual(choice.snapshot.context.fields[0].optionLabels, ["2", "3"]);
        assert.ok(choice.snapshot.context.question.includes("Choose a value"));
        assert.ok(!choice.snapshot.context.question.includes("First"));
        assert.deepEqual(await fill([{ id: "s1", value: "b" }], choice.snapshot), { filled: 1 });
        assert.equal(await page.evaluate(() => window.test.question.selectedChoice), 2);
        await page.evaluate(() => window.showQuizQuestion(false));
        assert.equal((await fill(quizAnswers, formula.snapshot, true)).filled, 2);
        assert.deepEqual(await page.evaluate(() => window.test.question.freeResponseAnswers), ["2", "5", "8"]);
        assert.equal(await page.evaluate(() => window.quizGrades), 0);
        await page.evaluate(() => {
            window.showQuizQuestion(true);
            window.test.question.selectedChoice = null;
            window.quizSeconds = 0;
        });
        assert.match((await fill([{ id: "s1", value: "a" }], choice.snapshot)).error, /没有待作答/);
        await page.evaluate(() => {
            window.quizSeconds = 60;
            window.test.test.submitted = true;
        });
        assert.match((await page.evaluate(() => academyQuestion())).error, /没有待作答/);
        assert.equal(await page.evaluate(() => window.test.question.selectedChoice), null);
        // A populated answer field can still be awaiting the native Submit action.
        // The scroll cursor may point at a previously graded question.
        for (const [path, globalName, multi] of [
            ["topics/7/lesson", "studentLesson", false],
            ["topics/7/review", "studentReview", false],
            ["multisteps/7", "studentMultistep", true],
        ]) {
            const url = `https://mathacademy.com/tasks/123/${path}`;
            await page.route(url, route => route.fulfill({contentType: "text/html", body:
                '<section id="step-1">Previous question <input readonly value="10"><button disabled>Submit</button></section>' +
                '<section id="step-2">Current question <input value="42"><button>Submit</button></section>' +
                '<section id="step-3" hidden>Another question <input><button disabled>Submit</button></section>'}));
            await page.goto(url);
            await page.addScriptTag({content: `window.academyQuestion = ${academyQuestion.toString()}`});
            await page.evaluate(globalName => {
                window.gradingCalls = 0;
                const steps = [1, 2, 3].map(number => {
                    const root = document.getElementById(`step-${number}`);
                    const input = root.querySelector("input");
                    const submitButton = root.querySelector("button");
                    submitButton.onclick = () => { window.gradingCalls++; };
                    const question = {id: number + 100, format: "FR", answer: number < 3 ? {value: input.value} : undefined};
                    return {id: number, number, unlocked: true, question, questionWidget: {
                        element: root, question, submitButton, answerSubmitted: number === 1,
                        getStudentAnswer: () => ({freeResponseAnswers: [input.value]}),
                    }};
                });
                window[globalName] = window.fixtureActivity = {step: steps[0], steps};
                if (globalName === "studentReview") {
                    // The widget can place its own Submit action in a page footer.
                    document.body.append(steps[1].questionWidget.submitButton);
                    steps[1].questionWidget.submitButton.id = "footer-submit";
                }
            }, globalName);
            const target = await bind();
            assert.ok(target.snapshot, `${path}: ${target.error}`);
            assert.equal(target.snapshot.step, multi ? "2/102" : "2");
            assert.equal(target.snapshot.context.fields[0].current, "42");
            const value = [{id: "s1", value: "43"}];
            assert.deepEqual(await fill(value, target.snapshot, true, {partial: true}), {conflicts: ["s1"]});
            assert.equal(await page.locator("#step-2 input").inputValue(), "42");
            await page.evaluate(() => { document.getElementById("step-3").hidden = false; });
            assert.ok((await bind()).error);
            assert.ok((await fill(value, target.snapshot, true, {partial: true, overwriteIds: ["s1"]})).error);
            await page.evaluate(() => { document.getElementById("step-3").hidden = true; });
            assert.deepEqual((await fill(value, target.snapshot, true, {partial: true, overwriteIds: ["s1"]})).readback, value);
            assert.equal(await page.evaluate(() => gradingCalls), 0);
            await page.evaluate(() => academyQuestion(null, [], false, {keyboard: true}));
            await page.locator("#step-2 input").focus();
            await page.keyboard.press("Enter");
            assert.equal(await page.evaluate(() => gradingCalls), 0);
            assert.equal(await page.evaluate(() => fixtureActivity.steps[1].questionWidget.submitButton === document.activeElement), true);
            await page.keyboard.press("Enter");
            assert.equal(await page.evaluate(() => gradingCalls), 1);
            await page.evaluate(() => {
                fixtureActivity.steps[1].questionWidget.answerSubmitted = true;
            });
            assert.ok((await bind()).error);
            assert.equal(await page.locator("#step-1 input").inputValue(), "10");
        }
        const twoBlanks = await browser.newPage();
        await twoBlanks.setContent('<div id="step-pair">First: <input> Second: <input><button disabled>Submit</button></div>');
        await twoBlanks.addScriptTag({content: `window.academyQuestion = ${academyQuestion.toString()}`});
        await twoBlanks.evaluate(() => {
            const inputs = [...document.querySelectorAll("input")];
            const button = document.querySelector("button");
            window.grades = 0;
            button.onclick = () => window.grades++;
            window.studentLesson = {step:{id:"pair",questionWidget:{submitButton:button,answerSubmitted:false,
                getStudentAnswer:()=>{const values=inputs.map(input=>input.value);while(values.at(-1)==="") values.pop(); return {freeResponseAnswers:window.compact ? values.filter(Boolean):values};}}}};
        });
        for (const compact of [false, true]) {
            for (const index of [0, 1]) {
                await twoBlanks.evaluate(compact => {
                    window.compact = compact;
                    for(const input of document.querySelectorAll("input")) input.value="";
                }, compact);
                const bound = await twoBlanks.evaluate(() => window.academyQuestion(null, [], false, {partial:true}));
                assert.deepEqual(bound.snapshot.context.fields.map(field => field.current), ["", ""]);
                const answer = [{id:`s${index+1}`,value:"8"}];
                const receipt = await twoBlanks.evaluate(([snapshot, answers]) => window.academyQuestion(snapshot,answers,true,{partial:true}), [bound.snapshot,answer]);
                assert.deepEqual(receipt.readback, answer);
                assert.equal(receipt.filled, 1);
                assert.deepEqual(await twoBlanks.locator("input").evaluateAll(nodes=>nodes.map(node=>node.value)), index===0?["8",""]:["","8"]);
                assert.equal(await twoBlanks.evaluate(()=>window.grades),0);
            }
        }
        await twoBlanks.close();
        // A new Lesson uses prefixed step markers, a nested topic model and
        // keeps its question widget inside the step wrapper, unlike Review.
        const lesson = await browser.newPage();
        const lessonURL = "https://mathacademy.com/tasks/83/topics/55/lesson";
        const choiceHTML = id => `<section id="step-q${id}"><div class="questionWidget"><p>Choose the larger number.</p>
            <table class="questionWidget-choicesTable"><tr><td><div class="questionWidget-choiceLetterCircle" id="questionWidget-choiceLetterCircle-${id}-a">A</div></td><td>2</td></tr>
            <tr><td><div class="questionWidget-choiceLetterCircle" id="questionWidget-choiceLetterCircle-${id}-b">B</div></td><td>5</td></tr></table>
            <button class="questionWidget-submitButton" disabled>Submit</button></div></section>`;
        await lesson.route(lessonURL, req => req.fulfill({contentType:"text/html",body:
            '<section id="step-t31">Introduction</section><section id="step-e32">Example</section>' + choiceHTML(93)}));
        await lesson.goto(lessonURL);
        await lesson.addScriptTag({content: "window.academyQuestion = "+academyQuestion.toString()});
        await lesson.evaluate(() => {
            const element = document.querySelector(".questionWidget");
            const submitButton = element.querySelector("button");
            const question = {id:93};
            const source = {element,question,submitButton,active:true,selectedChoice:null};
            const step = {id:"q93",question,unlocked:true,renamedWidget:source};
            const reading = {id:"e32",unlocked:true};
            const activity = {taskId:83,lesson:{topic:{id:55}},step:reading,steps:[reading,step]};
            Object.defineProperty(window,"renamedLesson",{value:activity,configurable:true});
            window.grades=0;
            submitButton.onclick=()=>window.grades++;
            for (const node of element.querySelectorAll(".questionWidget-choiceLetterCircle")) {
                node.onclick=()=>{
                    for(const item of element.querySelectorAll(".questionWidget-choiceLetterCircle")) item.removeAttribute("aria-checked");
                    node.setAttribute("aria-checked","true");
                    source.selectedChoice=node.id.endsWith("-a")?1:2;
                    submitButton.disabled=false;
                };
            }
        });
        const bindLesson = () => lesson.evaluate(() => academyQuestion(null,[],false,{partial:true,dropdown:true}));
        const lessonInitial = await bindLesson();
        assert.ok(lessonInitial.snapshot,lessonInitial.error);
        assert.equal(lessonInitial.snapshot.step,"q93");
        const fillLesson = snapshot => lesson.evaluate(snapshot => academyQuestion(snapshot,[{id:"s1",value:"b"}],true,{partial:true}),snapshot);
        await lesson.evaluate(()=>{window.duplicateLesson={...window.renamedLesson};});
        assert.equal((await fillLesson(lessonInitial.snapshot)).filled,undefined);
        await lesson.evaluate(()=>{delete window.duplicateLesson;window.renamedLesson.lesson.topic.id=59;});
        assert.equal((await bindLesson()).snapshot,undefined,"a mismatched activity must not fall back to native DOM");
        await lesson.evaluate(()=>{window.renamedLesson.lesson.topic.id=55;});
        assert.equal((await fillLesson(lessonInitial.snapshot)).filled,1);
        assert.equal(await lesson.evaluate(()=>window.grades),0);
        await lesson.evaluate(()=>{delete window.renamedLesson;});
        // A module-private activity exposes only native controls. The same
        // exact step, choice IDs and selection state must still be proven.
        const fromDOM = await bindLesson();
        assert.ok(fromDOM.snapshot,fromDOM.error);
        assert.equal(fromDOM.snapshot.step,"q93");
        assert.equal(fromDOM.snapshot.context.fields[0].current,"b");
        assert.equal((await fillLesson(lessonInitial.snapshot)).filled,undefined,"protect an existing answer");
        await lesson.evaluate(()=>{document.querySelector("button").disabled=true;});
        assert.equal((await bindLesson()).snapshot,undefined);
        assert.equal((await lesson.evaluate(()=>academyQuestion(null,[],false,{identityOnly:true}))).step,"q93",
            "a temporary selection state cannot erase the verified draft identity");
        await lesson.evaluate(()=>{
            document.querySelector('[aria-checked]').removeAttribute("aria-checked");
            document.querySelector("button").disabled=true;
        });
        const identity = await lesson.evaluate(()=>academyQuestion(null,[],false,{identityOnly:true}));
        assert.equal(identity.step,"q93");
        assert.equal(identity.question,93);
        const domInitial=await bindLesson();
        await lesson.evaluate(html=>{
            document.body.insertAdjacentHTML("beforeend",html);
            for(const node of document.querySelectorAll("#step-q94 .questionWidget-choiceLetterCircle")) node.onclick=()=>{};
        },choiceHTML(94));
        assert.equal((await fillLesson(domInitial.snapshot)).filled,undefined,"two visible questions are ambiguous");
        await lesson.evaluate(()=>document.getElementById("step-q94").remove());
        assert.equal((await fillLesson(domInitial.snapshot)).filled,1);
        assert.equal(await lesson.evaluate(()=>window.grades),0);
        await lesson.close();
        {
        // Bundle aliases change independently of the visible review widget.
        const review = await browser.newPage();
        const route = "https://mathacademy.com/tasks/82/topics/54/review";
        await review.route(route, req => req.fulfill({contentType:"text/html",body:
            '<div id="step-q91" class="questionWidget">Values: <div class="selectList"></div>' +
            '<mjx-container><mjx-math aria-hidden="true"><div class="selectList"></div>' +
            '<div class="selectList"></div></mjx-math></mjx-container>' +
            '<button class="questionWidget-submitButton" disabled>Submit</button></div>'}));
        await review.goto(route);
        await review.addScriptTag({content: "window.academyQuestion = "+academyQuestion.toString()});
        await review.evaluate(() => {
            const element = document.querySelector(".questionWidget");
            const submitButton = element.querySelector("button");
            window.grades = 0;
            submitButton.onclick = () => window.grades++;
            const selects = [...document.querySelectorAll(".selectList")].map(element => {
                element.innerHTML = '<span class="selectListFrame">?</span><span>A</span><span>B</span>';
                const frame = element.firstElementChild;
                const combo = {element,frame,questionId:91,config:{options:["A","B"]},selectedOption:null,
                    onSelect() {submitButton.disabled = selects.some(s => !s.selectedOption);},
                    reset() {this.selectedOption=null;frame.textContent="?";}};
                combo.options = [...element.children].slice(1).map((option,index)=>{
                    option.index=index;
                    option.onmousedown=()=>{
                        combo.selectedOption=option;
                        frame.textContent=option.textContent;
                        combo.onSelect();
                    };
                    return option;
                });
                return combo;
            });
            const question = {id:91};
            const step = {id:"q91",unlocked:true,question,
                bundleWidget:{element,question,submitButton,active:true,body:{selects}}};
            window.bundleActivity = {taskId:82,topicId:54,step,steps:[step]};
            window.MathJax = {startup:{document:{getMathItemsWithin:([typesetRoot])=>[
                {math:"wrong nested option"}, {typesetRoot,math:"x=" + String.raw`\left\{\left(A\right)_{(S1)}\right\},y=\left\{\left(A\right)_{(S2)}\right\}`},
            ]}}};
        });
        const bind = () => review.evaluate(() => academyQuestion(null,[],false,{dropdown:true,partial:true}));
        const draft = await bind();
        assert.ok(draft.snapshot, draft.error);
        assert.match(draft.snapshot.context.question,/x=\[\[s2\]\],y=\[\[s3\]\]/);
        assert.ok(!draft.snapshot.context.question.includes("wrong nested option"));
        const commit = () => review.evaluate(snapshot => academyQuestion(snapshot,
            ["o1","o2","o1"].map((value,i)=>({id:"s"+(i+1),value})),true,
            {dropdown:true,partial:true}),draft.snapshot);
        // A bundle can leave its cursor on the graded step. Bind only the
        // unique unlocked widget, independently of scroll position.
        await review.evaluate(()=>{
            const a=window.bundleActivity;
            const stale={id:"graded",unlocked:true,question:{id:90,answer:"done"}};
            a.steps.unshift(stale);
            a.step=stale;
            a.steps.push({id:"next",unlocked:false,question:{id:92}});
        });
        assert.deepEqual((await bind()).snapshot,draft.snapshot);
        await review.evaluate(()=>{
            const a=window.bundleActivity;
            const el=document.createElement("div");
            el.id="step-next";el.className="questionWidget";
            el.innerHTML='<input><button class="questionWidget-submitButton" disabled>Submit</button>';
            document.body.append(el);
            const next=a.steps.at(-1);
            next.unlocked=true;
            next.ui={element:el,question:next.question,active:true,submitButton:el.querySelector("button")};
        });
        assert.equal((await bind()).snapshot,undefined,"two live widgets must not be guessed");
        assert.equal((await commit()).filled,undefined,"a previously bound answer must be revalidated");
        await review.evaluate(()=>{
            const a=window.bundleActivity;
            a.steps.at(-1).ui.active=false;
        });
        assert.deepEqual((await bind()).snapshot,draft.snapshot);
        await review.evaluate(() => { window.duplicate = {...window.bundleActivity}; });
        assert.equal((await commit()).filled, undefined);
        await review.evaluate(() => {delete window.duplicate;});
        const saved = await commit();
        assert.equal(saved.filled,3,saved.error);
        await review.evaluate(()=>{
            const a=window.bundleActivity;
            a.step=a.steps[1];a.steps=[a.step];
            document.getElementById("step-next").remove();
        });
        assert.deepEqual((await bind()).snapshot.context.fields.map(f=>f.current),["o1","o2","o1"]);
        assert.equal(await review.evaluate(()=>window.grades),0);
        await review.evaluate(() => {window.bundleActivity.topicId=57;});
        assert.equal((await bind()).snapshot,undefined);
        await review.evaluate(() => {
            window.bundleActivity.topicId=54;
            const w=window.bundleActivity.step.bundleWidget;
            const table=document.createElement("table");
            table.className="questionWidget-choicesTable";
            w.selectedChoice=null;
            w.submitButton.disabled=true;
            for (const [i,letter] of [..."abcde"].entries()) {
                const tr=table.insertRow();
                const button=document.createElement("div");
                button.className="questionWidget-choiceLetterCircle";
                button.id="questionWidget-choiceLetterCircle-91-"+letter;
                button.textContent=letter;
                button.onclick=()=>{w.selectedChoice=i+1;w.submitButton.disabled=false;};
                tr.insertCell().append(button);
                tr.insertCell().textContent="Item "+i;
            }
            w.body=undefined;
            w.element.replaceChildren("Select an item",table,w.submitButton);
        });
        const fillAll = async values => {
            const data=await bind();
            assert.ok(data.snapshot,data.error);
            return review.evaluate(({snapshot,values}) => academyQuestion(snapshot,
                values.map((value,i)=>({id:"s"+(i+1),value})),true,
                {dropdown:true,partial:true}),{snapshot:data.snapshot,values});
        };
        assert.deepEqual((await fillAll(["d"])).readback,[{id:"s1",value:"d"}]);
        assert.deepEqual((await fillAll(["c"])).conflicts,["s1"]);
        await review.evaluate(() => {
            const w=window.bundleActivity.step.bundleWidget;
            w.selectedChoice=null;
            w.submitButton.disabled=true;
            for(const el of w.element.querySelectorAll(".questionWidget-choiceLetterCircle")) {
                el.onclick=()=>{
                    el.style.background="navy";
                    el.style.color="white";
                    w.submitButton.disabled=false;
                };
            }
        });
        assert.deepEqual((await fillAll(["b"])).readback,[{id:"s1",value:"b"}]);
        assert.deepEqual((await fillAll(["e"])).conflicts,["s1"]);
        await review.evaluate(() => {
            const first=document.querySelector(".questionWidget-choiceLetterCircle");
            first.style.background="teal";
            first.style.color="white";
        });
        assert.equal((await bind()).snapshot,undefined);
        await review.evaluate(() => {
            const w=window.bundleActivity.step.bundleWidget;
            w.submitButton.disabled=true;
            const field=document.createElement("input");
            field.oninput=()=>{w.submitButton.disabled=!field.value;};
            w.element.replaceChildren("Your answer",field,w.submitButton);
        });
        assert.deepEqual((await fillAll(["8"])).readback,[{id:"s1",value:"8"}]);
        assert.equal(await review.evaluate(()=>window.grades),0);
        await review.close();
        }
        {
            const page = await browser.newPage();
            const route = "https://mathacademy.com/tasks/38/diagnostics/51";
            await page.route(route, req => req.fulfill({contentType:"text/html",body:
                '<div id="dynamic-question" class="questionWidget">Choose one<table class="questionWidget-choicesTable"></table>'+
                '<button class="questionWidget-submitButton" disabled>Submit</button></div>'}));
            await page.goto(route);
            await page.addScriptTag({content:"window.academyQuestion = "+academyQuestion.toString()});
            await page.evaluate(()=>{
                const element=document.querySelector(".questionWidget"), question={id:91};
                const submitButton=element.querySelector("button");
                const widget={element,question,submitButton,active:true,selectedChoice:null};
                window.grades=0;
                submitButton.onclick=()=>window.grades++;
                for(const [i,letter] of [..."abcde"].entries()) {
                    const row=element.querySelector("table").insertRow(), choice=document.createElement("div");
                    choice.className="questionWidget-choiceLetterCircle";
                    choice.id=`questionWidget-choiceLetterCircle-${question.id}-${letter}`;
                    choice.textContent=letter;
                    choice.onclick=()=>{widget.selectedChoice=i+1;submitButton.disabled=false;};
                    row.insertCell().append(choice);
                    row.insertCell().textContent="Item "+i;
                }
                window.generatedActivity={taskId:38,diagnosticId:51,question,generatedWidget:widget};
            });
            const bind=()=>page.evaluate(()=>academyQuestion());
            const draft=await bind();
            assert.ok(draft.snapshot,draft.error);
            assert.equal(draft.snapshot.step,"diagnostic/51/91");
            assert.deepEqual(await page.evaluate(()=>academyQuestion(null,[],false,{identityOnly:true})),
                {step:"diagnostic/51/91",part:undefined,task:38,attempt:51,question:91,root:"dynamic-question",submitted:false});
            const fill=(snapshot,value)=>page.evaluate(([snapshot,value])=>academyQuestion(snapshot,[{id:"s1",value}],true),[snapshot,value]);
            await page.evaluate(()=>{window.duplicate={...window.generatedActivity};});
            assert.equal((await fill(draft.snapshot,"b")).filled,undefined);
            await page.evaluate(()=>{delete window.duplicate;});
            assert.deepEqual((await fill(draft.snapshot,"d")).readback,[{id:"s1",value:"d"}]);
            assert.equal(await page.evaluate(()=>window.grades),0);
            await page.evaluate(()=>{
                const activity=window.generatedActivity, widget=activity.generatedWidget;
                activity.question={id:92};
                widget.question=activity.question;
                const field=document.createElement("input");
                field.oninput=()=>{widget.submitButton.disabled=!field.value;};
                widget.submitButton.disabled=true;
                widget.element.replaceChildren("Your answer",field,widget.submitButton);
            });
            assert.equal((await fill(draft.snapshot,"a")).filled,undefined);
            const second=await bind();
            assert.ok(second.snapshot,second.error);
            assert.deepEqual((await fill(second.snapshot,"8")).readback,[{id:"s1",value:"8"}]);
            assert.equal(await page.evaluate(()=>window.grades),0);
            await page.evaluate(()=>{window.generatedActivity.generatedWidget.active=false;});
            assert.equal((await bind()).snapshot,undefined);
            await page.close();
        }
        console.log(
            "Verified Lesson, Review, Multistep, Quiz and Diagnostic bindings, partial two-blank readback, stale questions, and no grading",
        );
    } finally {
        await browser.close();
    }
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
