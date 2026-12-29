const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("./acceptance-chromium.cjs");

async function main() {
    assert.equal(process.platform, "darwin");
    const { WebAnswerBridge } = await import("../src/main/webAnswerBridge.ts");
    const resources = process.env.ANNOTATION_RESOURCES;
    assert.ok(resources && path.isAbsolute(resources));
    const temporary = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "ac-chrome-"));
    const host = path.join(temporary, "native host");
    fs.copyFileSync(path.join(resources, "math-academy-host"), host);
    fs.chmodSync(host, 0o755);
    const profile = path.join(temporary, "profile");
    const extension = path.join(resources, "math-academy-extension");
    const bridge = new WebAnswerBridge();
    const edgeProfile = path.join(temporary, "edge-profile");
    await bridge.start(host, temporary, true, [profile, edgeProfile]);
    const manifest = "edu.memo.annotationcapture.mathacademy.json";
    const registered = path.join(profile, "NativeMessagingHosts", manifest);
    assert.equal(JSON.parse(fs.readFileSync(registered)).path, host);
    assert.deepEqual(fs.readFileSync(path.join(edgeProfile, "NativeMessagingHosts", manifest)), fs.readFileSync(registered));
    const browser = await chromium.launchPersistentContext(profile, {
        channel: "chromium", headless: true,
        args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
    });
    try {
        await browser.route("https://**/*", route => {
            if (new URL(route.request().url()).host === "www.mathacademy.com") {
                const dropdown = new URL(route.request().url()).pathname.endsWith("/dropdown-fixture");
                return route.fulfill({ contentType: "text/html", body: dropdown
                    ? '<div id="step-dropdown">Answer <span id="dropdown"><i style="display:inline-block;width:50px;height:20px"></i></span><button disabled>Submit</button></div>'
                    : '<div id="step-current">A <input> B <input value="0"> C <input><button disabled>Submit</button></div>' });
            }
            if (new URL(route.request().url()).host === "memoedu.github.io") {
                return route.fulfill({ contentType: "text/html", body: "<main>Fixture</main>" });
            }
            if (new URL(route.request().url()).host === "unadapted.example") {
                return route.fulfill({ contentType: "text/html", body: "<main>Unadapted site</main>" });
            }
            return route.abort();
        });
        const page = await browser.newPage();
        await page.goto("https://www.mathacademy.com/tasks/annotation-fixture");
        await page.evaluate(() => {
            const inputs = [...document.querySelectorAll("input")];
            const button = document.querySelector("button");
            window.grades = 0;
            button.onclick = () => { window.grades++; };
            window.studentLesson = { step: { id: "current", questionWidget: {
                submitButton: button, answerSubmitted: false,
                getStudentAnswer: () => ({ freeResponseAnswers: inputs.map(i => i.value) }),
            }}};
        });
        await page.bringToFront();
        const point = await page.evaluate(() => ({x: screenX + 32, y: screenY + 48}));
        let binding, failure;
        for (let attempt = 0; attempt < 30 && !binding; attempt++) {
            try { binding = await bridge.bind(point); }
            catch (error) { failure = error; await new Promise(ok => setTimeout(ok, 350)); }
        }
        assert.ok(binding, failure?.message);
        assert.equal(binding.siteId, "math-academy");
        const receipt = await bridge.fill(binding, [{id: "s1", value:"2"}, {id:"s3", value:"5"}]);
        assert.equal(receipt.filled, 2);
        assert.deepEqual(receipt.readback.map(a => a.value), ["2","5"]);
        assert.deepEqual(await page.locator("input").evaluateAll(nodes => nodes.map(i => i.value)), ["2","0","5"]);
        assert.equal(await page.locator("button").isDisabled(), true);
        assert.ok(receipt.timings.confirmMs < 150, JSON.stringify(receipt.timings));
        assert.equal(await page.evaluate(() => window.grades), 0);
        const filled = await bridge.bind(point);
        assert.equal(filled.partial, true);
        const replacement = [{ id: "s2", value: "8" }];
        assert.deepEqual(await bridge.fill(filled, replacement), { conflicts: ["s2"] });
        assert.deepEqual(await page.locator("input").evaluateAll(nodes => nodes.map(i => i.value)), ["2","0","5"]);
        assert.equal((await bridge.fill(filled, replacement, ["s2"])).filled, 1);
        assert.deepEqual(await page.locator("input").evaluateAll(nodes => nodes.map(i => i.value)), ["2","8","5"]);
        await page.goto("https://www.mathacademy.com/tasks/14/multisteps/9");
        await page.evaluate(() => {
            document.body.innerHTML = '<div id="step-1">Given <mjx-container aria-label="x^3"></mjx-container></div>' +
                '<div id="step-2">First part <input><button disabled>Submit</button></div>';
            const intro = { number: 1 };
            const input = document.querySelector("input");
            const step = { number: 2, unlocked: true, question: { id: 61, format: "FR" } };
            window.studentMultistep = { step: intro, steps: [intro, step] };
            setTimeout(() => {
                step.questionWidget = {
                    question: step.question, element: input.parentElement, submitButton: document.querySelector("button"),
                    getStudentAnswer: () => ({ freeResponseAnswers: [input.value] }),
                };
            }, 200);
        });
        const multi = await bridge.bind(point);
        assert.match(multi.context.question, /Given \$x\^3\$\s+First part/);
        assert.equal((await bridge.fill(multi, [{ id: "s1", value: "7" }])).readback[0].value, "7");
        assert.equal(await page.locator("input").inputValue(), "7");
        await page.goto("https://www.mathacademy.com/tasks/dropdown-fixture");
        await assert.rejects(bridge.fill(binding, [{id:"s1",value:"7"}]));
        await page.evaluate(() => {
            const element = document.querySelector("#dropdown"), frame = element.firstElementChild;
            const select = {
                element, frame, locked:false, selected:-1, config:{ options:["$1.5$", "$2.5$"] },
                getSelectedIndex() { return this.selected; },
                reset() { this.selected = -1; frame.textContent = ""; },
                onSelect() {},
            };
            select.options = select.config.options.map((label, index) => {
                const el = document.createElement("span");
                el.index = index;
                el.hidden = true;
                el.onmousedown = () => { select.selected = index; frame.textContent = label; select.onSelect(); };
                element.appendChild(el);
                return el;
            });
            window.studentLesson = { step:{ id:"dropdown", questionWidget:{
                body:{ selects:[select] },
                submitButton:document.querySelector("button"),
                getStudentAnswer:()=>({ selectedOptions:select.selected === -1 ? [] : [select.selected] }),
            } } };
        });
        const dropdown = await bridge.bind(point);
        assert.deepEqual(dropdown.context.fields[0].optionLabels, ["$1.5$", "$2.5$"]);
        assert.equal((await bridge.fill(dropdown, [{id:"s1",value:"o2"}])).filled, 1);
        assert.equal(await page.locator("#dropdown i").textContent(), "$2.5$");
        const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
        await worker.evaluate(() => chrome.storage.local.set({
            whiteboardLanguage: "en",
            whiteboardShortcutMode: "page",
            whiteboardPageClicks: true,
            whiteboardPageClickSite: "math-academy",
        }));
        async function visibleBoard(tab, mode) {
            for (let attempt = 0; attempt < 100; attempt++) {
                for (const frame of tab.frames().filter(frame => frame.url().includes("whiteboard.html"))) {
                    const element = await frame.frameElement();
                    if (await element.evaluate((node, mode) => !node.hidden &&
                        node.classList.contains(mode) && node.style.visibility === "visible", mode)) {
                        await frame.locator("#board").waitFor({ timeout: 5000 });
                        return frame;
                    }
                }
                await tab.waitForTimeout(100);
            }
            throw Error("Native shortcut did not open " + mode);
        }
        await page.bringToFront();
        assert.equal(await bridge.annotatePage(), true, "Math Academy receives native Alt+W");
        const overlay = await visibleBoard(page, "page");
        assert.equal(await bridge.annotatePage(), true, "Active full-page board claims native Alt+W");
        assert.equal(await visibleBoard(page, "page"), overlay);
        await worker.evaluate(() => chrome.storage.local.set({whiteboardShortcutMode: "paper"}));
        assert.equal(await bridge.annotatePage(), true, "Native Alt+W can switch to the configured side board");
        const paper = await visibleBoard(page, "paper");
        assert.equal(await bridge.annotatePage(), true, "Active side board claims native Alt+W");
        assert.equal(await visibleBoard(page, "paper"), paper);
        const site = await browser.newPage();
        await site.goto("https://memoedu.github.io/GraspMemoEdu-Pages/#/");
        await site.bringToFront();
        assert.equal(await bridge.annotatePage(), false);
        const acceptAnnotation = () => site.evaluate(() => {
            window.calls = 0;
            window.addEventListener("graspmemoedu:annotate-page", event => {
                window.calls++;
                event.preventDefault();
            });
        });
        await acceptAnnotation();
        assert.equal(await bridge.annotatePage(), true);
        // Enter the app without document_start, as on a tab predating the extension.
        await site.goto("https://memoedu.github.io/other/");
        await acceptAnnotation();
        assert.equal(await bridge.annotatePage(), true, "An authorized ordinary page uses the extension board");
        await visibleBoard(site, "paper");
        assert.equal(await site.evaluate(() => window.calls), 0);
        await site.evaluate(() => history.replaceState(null, "", "/GraspMemoEdu-Pages/#/"));
        assert.equal(await bridge.annotatePage(), true, "Existing document without content script");
        const unrelated = await browser.newPage();
        await unrelated.goto("https://unadapted.example/");
        await unrelated.bringToFront();
        assert.equal(await bridge.annotatePage(), false, "An unauthorized page leaves the desktop shortcut available");
        await unrelated.close();
        await page.bringToFront();
        assert.equal(await bridge.annotatePage(), true, "The foreground MA board takes priority again");
        assert.equal(await visibleBoard(page, "paper"), paper);
        assert.equal(await site.evaluate(() => window.calls), 1);
        console.log("Mac native messaging verified: MA page/side board and repeated shortcuts, authorized ordinary page, GraspMemoEdu foreground handoff, dropdowns, multi-field readback, occupied field, stale document and manual grading");
    } finally {
        await browser.close();
        bridge.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
