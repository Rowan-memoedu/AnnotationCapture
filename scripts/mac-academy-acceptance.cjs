const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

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
                return route.fulfill({ contentType: "text/html", body:
                    '<div id="step-current">A <input> B <input value="0"> C <input><button disabled>Submit</button></div>' });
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
        await page.goto("https://www.mathacademy.com/tasks/another-fixture");
        await assert.rejects(bridge.fill(binding, [{id:"s1",value:"7"}]));
        console.log("Mac native messaging verified: extension, multi-field readback, occupied field, stale document and manual grading");
    } finally {
        await browser.close();
        bridge.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
