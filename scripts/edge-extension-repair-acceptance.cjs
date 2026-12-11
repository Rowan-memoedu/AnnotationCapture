// Test an installed legacy extension in the same Edge profile and directory before and after repair.
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const root = process.env.ANNOTATION_EVIDENCE;
const app = process.env.ANNOTATION_REPAIR_APP;
const legacy = process.env.ANNOTATION_LEGACY_EXTENSION;
const id = "gdejildelbenfhefjohighebigmnmame";
const url = "https://www.mathacademy.com/tasks/12/lesson";
const version = worker => worker.evaluate(() => chrome.runtime.getManifest().version);

async function main() {
    assert.ok([root, app, legacy].every(p => p && path.isAbsolute(p)));
    const expected = JSON.parse(fs.readFileSync(path.join(app, "resources", "math-academy-extension", "manifest.json"))).version;
    fs.mkdirSync(root, { recursive: true });
    const fixture = fs.mkdtempSync(path.join(root, "edge-repair-"));
    const config = path.join(fixture, "profile");
    const target = path.join(fixture, "separate-download", "browser");
    fs.cpSync(legacy, target, { recursive: true });
    const context = await chromium.launchPersistentContext(config, {
        channel: "msedge", headless: true, ignoreDefaultArgs: ["--disable-extensions"],
        args: ["--disable-extensions-except=" + target, "--load-extension=" + target],
    });
    try {
        const page = context.pages()[0];
        const matches = worker => worker.url().startsWith("chrome-extension://" + id);
        const before = context.serviceWorkers().find(matches)
            || await context.waitForEvent("serviceworker", { predicate: matches });
        assert.equal(await version(before), "1.3.3");
        await context.route("https://**/*", route => route.request().url() === url
            ? route.fulfill({ contentType: "text/html", body: `
                <div id="step-1"><input id="first"><input id="second"></div>
                <button>Submit</button>
                <script>
                    const submitButton = document.querySelector("button");
                    window.studentLesson = {step:{id:1,questionWidget:{submitButton}}};
                    window.grades = 0;
                    submitButton.onclick = () => { window.grades++; };
                </script>` })
            : route.abort());
        await page.goto(url);
        assert.equal(await page.evaluate(() => Boolean(window[Symbol.for("AnnotationCapture.MathAcademy.keyboard")])), false);

        const shell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
        const packagedScript = path.join(app, "resources", "repair-edge-extension.ps1");
        const script = fs.existsSync(packagedScript) ? packagedScript : path.join(__dirname, "repair-edge-extension.ps1");
        const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
            "-ApplicationRoot", app, "-EdgeUserDataRoot", config];
        const prefsPath = path.join(config, "Default", "Secure Preferences");
        const original = () => JSON.parse(fs.readFileSync(prefsPath, "utf8")).extensions?.settings?.[id];
        const prefsDeadline = Date.now() + 10000;
        while (Date.now() < prefsDeadline && (!fs.existsSync(prefsPath) || !original())) {
            await new Promise(resolve => setTimeout(resolve, 150));
        }
        assert.equal(path.resolve(original().path), target);
        const marker = path.join(target, "keep-this-note.txt");
        fs.writeFileSync(marker, "unmanaged fixture");
        const refusal = spawnSync(shell, args, { windowsHide: true, encoding: "utf8", timeout: 15000 });
        assert.notEqual(refusal.status, 0);
        assert.match(refusal.stderr, /contains files outside/);
        assert.equal(fs.readFileSync(marker, "utf8"), "unmanaged fixture");
        fs.unlinkSync(marker);
        const repair = () => JSON.parse(execFileSync(shell, args, { windowsHide: true, encoding: "utf8", timeout: 20000 }));
        const receipt = repair();
        assert.equal(receipt.status, "files-replaced");
        assert.equal(receipt.previousFileVersion, "1.3.3");
        assert.equal(receipt.fileVersion, expected);
        assert.equal(path.resolve(receipt.path), target);
        assert.equal(JSON.parse(fs.readFileSync(path.join(receipt.backup, "manifest.json"))).version, "1.3.3");
        assert.equal(repair().status, "current-files");
        assert.equal(await version(before), "1.3.3");
        const reloaded = context.waitForEvent("serviceworker", { predicate: worker => worker !== before && matches(worker) });
        await before.evaluate(() => { setTimeout(() => chrome.runtime.reload(), 0); });
        const current = await reloaded;
        assert.equal(await version(current), expected);
        const nativeError = await current.evaluate(() => new Promise(resolve => {
            const port = chrome.runtime.connectNative("edu.memo.annotationcapture.mathacademy");
            const confirmed = setTimeout(() => { port.disconnect(); resolve(null); }, 5500);
            port.onDisconnect.addListener(() => {
                clearTimeout(confirmed);
                resolve(chrome.runtime.lastError?.message || "Native messaging disconnected.");
            });
        }));
        assert.equal(nativeError, null);
        await page.waitForFunction(() => window[Symbol.for("AnnotationCapture.MathAcademy.keyboard")] === true);
        await page.locator("#first").focus();
        await page.keyboard.press("ArrowDown");
        assert.equal(await page.evaluate(() => document.activeElement.id), "second");
        await page.keyboard.press("Enter");
        assert.equal(await page.evaluate(() => document.activeElement.tagName), "BUTTON");
        assert.equal(await page.evaluate(() => window.grades), 0);
        await page.keyboard.press("Enter");
        assert.equal(await page.evaluate(() => window.grades), 1);
        console.log(JSON.stringify({ legacy: "1.3.3", loaded: expected, existingProfile: true, samePath: true,
            extensionDirectory: target, unrelatedFileProtected: true, reload: true, nativeBridge: true, arrows: true, enter: true }));
    } finally {
        await context.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
