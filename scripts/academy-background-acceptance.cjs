const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { isolateWindow, prepareProfile } = require("./acceptance-window.cjs");

async function run() {
    const root = process.env.ANNOTATION_EVIDENCE;
    if (!root || !path.isAbsolute(root)) throw Error("Set ANNOTATION_EVIDENCE to an absolute output directory");
    fs.mkdirSync(root, { recursive: true });
    const profile = fs.mkdtempSync(path.join(root, "background-"));
    prepareProfile(profile, { archiveRoot: path.join(profile, "archives"), whiteboardAutoOpen: false });
    const exe = process.env.ANNOTATION_EXE;
    const app = await _electron.launch({
        executablePath: exe || path.resolve("node_modules/electron/dist/electron.exe"),
        args: [...(exe ? [] : ["."]), "--userData", profile, "--testMode"],
    });
    try {
        const panel = await app.firstWindow();
        await panel.waitForSelector("#ac-invite-code");
        await isolateWindow(app, panel);
        await app.evaluate(({ ipcMain, nativeImage, screen }) => {
            let pendingFill;
            const replace = (name, fn) => {
                ipcMain.removeHandler("annotation:" + name);
                ipcMain.handle("annotation:" + name, fn);
            };
            replace("screenshots", () => screen.getAllDisplays().map(d => {
                const width = Math.round(d.size.width * d.scaleFactor), height = Math.round(d.size.height * d.scaleFactor);
                const png = nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 255), { width, height }).toDataURL();
                return { id:d.id, bounds:d.bounds, scaleFactor:d.scaleFactor, png };
            }));
            replace("webAnswerTarget", () => ({}));
            replace("webAnswerRecognize", (_event, request) => new Promise((resolve, reject) => {
                pendingFill = { resolve, reject, mode: request.mode, rect: request.rect };
            }));
            replace("webAnswerFill", () => ({ filled: 1 }));
            ipcMain.handle("test:pending", () => pendingFill?.mode);
            ipcMain.handle("test:completeFill", (_event, fail) => {
                if (!pendingFill) throw Error("No pending fill");
                const { resolve, reject } = pendingFill;
                pendingFill = undefined;
                if (fail) reject(Error("test failure"));
                else resolve("fixture-recognition");
            });
        });
        const opened = app.waitForEvent("window");
        const capture = () => panel.evaluate(() => require("electron").ipcRenderer.invoke("annotation:capture", "full"));
        await capture();
        const canvas = await opened;
        await canvas.waitForFunction(() => document.body.dataset.acReady === "true");
        await isolateWindow(app, canvas, true);
        await canvas.waitForFunction(() => document.querySelector("#draw_free_pencil")?.classList.contains("select"));
        await canvas.mouse.move(220, 180); await canvas.mouse.down();
        await canvas.mouse.move(280, 220, { steps:8 }); await canvas.mouse.up();
        const win = await app.browserWindow(canvas);
        const attempt = async (mode) => {
            const submit = canvas.locator("#tool_web_answer_submit");
            if (mode === "latex") await submit.click();
            else {
                await submit.hover();
                await canvas.locator(mode === "calculatorDecimal" ? "#ac-submit-decimal" : "#ac-submit-region").click();
            }
            const selection = canvas.locator("#ac-selection");
            if (mode === "calculatorCas") {
                await selection.waitFor();
                assert.deepEqual(await canvas.locator("#ac-output-format option").allTextContents(),
                    ["普通数学公式", "CAS 化简", "Calculate（保留小数）"]);
                assert.equal(await canvas.locator("#ac-answer-placement").count(), 0);
                await canvas.locator("#ac-output-format").selectOption(mode);
                const b = await selection.boundingBox();
                await canvas.mouse.move(b.x+1,b.y+1); await canvas.mouse.down();
                await canvas.mouse.move(b.x+b.width-1,b.y+b.height-1,{steps:4}); await canvas.mouse.up();
            }
            const deadline = Date.now() + 5000;
            let pending;
            while (!(pending = await panel.evaluate(() => require("electron").ipcRenderer.invoke("test:pending")))) {
                assert.ok(Date.now() < deadline, "Expected a pending fill");
                await delay(50);
            }
            assert.equal(pending, mode);
            assert.equal(await win.evaluate(w=>w.isVisible()), false);
            assert.equal(await canvas.locator("#ac-submitting").count(), 0);
            assert.equal(await selection.count(), 0);
        };
        const completeFill = fail => panel.evaluate(
            fail => require("electron").ipcRenderer.invoke("test:completeFill", fail), fail,
        );
        await attempt("calculatorCas");
        await completeFill(true);
        await canvas.waitForFunction(() => document.querySelector("#ac-capture-status")?.textContent.includes("test failure"));
        assert.equal(await win.evaluate(w=>w.isVisible()), false);
        await capture();
        await canvas.locator("#ac-capture-status.ac-error").waitFor();
        assert.equal(await win.evaluate(w=>w.isVisible()), true);
        await attempt("latex");
        await completeFill(true);
        await canvas.waitForFunction(() => document.querySelector("#ac-capture-status")?.textContent.includes("test failure"));
        await capture();
        await canvas.locator("#ac-capture-status.ac-error").waitFor();
        await attempt("calculatorDecimal");
        const closed = canvas.waitForEvent("close");
        await completeFill(false);
        await closed;
        console.log("Verified a hidden native window during fill, silent failure, explicit retry and successful completion");
    } finally {
        await app.evaluate(({app}) => app.exit()).catch(()=>{});
    }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
