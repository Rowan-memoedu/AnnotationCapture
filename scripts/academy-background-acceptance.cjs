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
        executablePath: exe || require("electron"),
        args: [...(exe ? [] : ["."]), "--userData", profile, "--testMode"],
    });
    try {
        const panel = await app.firstWindow();
        await panel.waitForSelector("#ac-invite-code");
        await isolateWindow(app, panel);
        await app.evaluate(({ ipcMain, nativeImage, screen }) => {
            const pendingFills = new Map();
            let lastPending;
            const fills = [];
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
                lastPending = { id: request.archiveId, mode: request.mode };
                pendingFills.set(request.archiveId, { resolve, reject });
            }));
            replace("webAnswerFill", (_event, id) => {
                fills.push(id);
                return { filled: 1 };
            });
            ipcMain.handle("test:pending", () => lastPending);
            ipcMain.handle("test:fills", () => fills);
            ipcMain.handle("test:completeFill", (_event, id, fail) => {
                const { resolve, reject } = pendingFills.get(id);
                pendingFills.delete(id);
                if (lastPending?.id === id) lastPending = undefined;
                if (fail) reject(Error("test failure"));
                else resolve("fixture-recognition");
            });
        });
        const opened = app.waitForEvent("window");
        const capture = () => panel.evaluate(() => require("electron").ipcRenderer.invoke("annotation:capture", "full"));
        await capture();
        let canvas = await opened;
        await canvas.waitForFunction(() => document.body.dataset.acReady === "true");
        await isolateWindow(app, canvas, true);
        await canvas.waitForFunction(() => document.querySelector("#draw_free_pencil")?.classList.contains("select"));
        const submit = canvas.locator("#draw_main > #tool_web_answer_submit.ac-tool-icon");
        const region = canvas.locator("#draw_side > #draw_submit_i.draw_items > #draw_submit_region.ac-tool-icon");
        const decimal = canvas.locator("#draw_submit_decimal.ac-tool-icon");
        const drawBar = canvas.locator("#draw_bar");
        const sideBar = canvas.locator("#draw_side");
        const waitExpanded = expanded => canvas.waitForFunction(
            value => document.querySelector("#tool_web_answer_submit").getAttribute("aria-expanded") === String(value), expanded,
        );

        await submit.hover();
        await canvas.mouse.move(230, 260);
        await delay(160);
        assert.equal(await sideBar.evaluate(el => el.inert), true);
        await submit.hover();
        await waitExpanded(true);
        await canvas.waitForFunction(() => {
            const side = document.querySelector("#draw_side");
            const parent = side.parentElement.getBoundingClientRect();
            const rect = side.getBoundingClientRect();
            return Math.abs(rect.left - parent.left - Number.parseFloat(side.style.left)) < 1 &&
                Math.abs(rect.top - parent.top - Number.parseFloat(side.style.top)) < 1;
        });
        const triggerBox = await submit.boundingBox();
        const regionBox = await region.boundingBox();
        assert.equal(regionBox.width, triggerBox.width);
        assert.equal(regionBox.height, triggerBox.height);
        const decimalBox = await decimal.boundingBox();
        assert.ok(Math.abs(decimalBox.x - regionBox.x) < 1);
        assert.ok(Math.abs(decimalBox.y - regionBox.y - regionBox.height) < 1);
        await canvas.mouse.move(regionBox.x + regionBox.width / 2, regionBox.y + regionBox.height / 2, {steps: 8});
        await delay(160);
        assert.equal(await submit.getAttribute("aria-expanded"), "true");
        assert.equal(await canvas.getByText("区域选择", {exact: true}).evaluate(tip =>
            Number(getComputedStyle(tip).zIndex) > Number(getComputedStyle(document.querySelector("#draw_bar")).zIndex)
        ), true);
        await canvas.screenshot({path: path.join(profile, "native-submit-sidebar.png")});
        await canvas.locator("#ac-whiteboard").hover();
        await canvas.waitForFunction(() => document.querySelector("#ac-whiteboard").getAttribute("aria-expanded") === "true");
        await waitExpanded(false);
        await canvas.mouse.move(230, 260);
        await canvas.waitForFunction(() => document.querySelector("#draw_side").inert);

        await submit.focus();
        await submit.press("ArrowRight");
        await waitExpanded(true);
        assert.equal(await region.evaluate(el => el === document.activeElement), true);
        await canvas.locator("#ac-whiteboard").focus();
        await canvas.locator("#ac-collapse-tools").focus();
        await canvas.evaluate(() => {
            document.body.tabIndex = -1;
            document.body.focus();
        });
        await canvas.waitForFunction(() => document.querySelector("#draw_side").inert);

        const left = await drawBar.evaluate(el => {
            const original = el.style.left;
            el.style.left = `${innerWidth - el.offsetWidth - 2}px`;
            return original;
        });
        await submit.hover();
        await waitExpanded(true);
        const edgeTrigger = await submit.boundingBox();
        await canvas.waitForFunction(
            x => document.querySelector("#draw_side").getBoundingClientRect().right <= x + 1, edgeTrigger.x,
        );
        await canvas.screenshot({path: path.join(profile, "native-submit-sidebar-edge.png")});
        await canvas.locator("#ac-collapse-tools").click();
        assert.equal(await sideBar.evaluate(el => el.inert), true);
        await canvas.locator("#ac-toolbar-ball").click();
        await waitExpanded(false);
        await drawBar.evaluate((el, original) => { el.style.left = original; }, left);

        const drawInk = async () => {
            await canvas.mouse.move(220, 180); await canvas.mouse.down();
            await canvas.mouse.move(280, 220, { steps:8 }); await canvas.mouse.up();
        };
        const attempt = async (mode) => {
            await drawInk();
            const submit = canvas.locator("#tool_web_answer_submit");
            if (mode === "latex") await submit.click();
            else {
                await canvas.mouse.move(230, 260);
                await submit.hover();
                await waitExpanded(true);
                await canvas.locator(mode === "calculatorDecimal" ? "#draw_submit_decimal" : "#draw_submit_region").click();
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
            assert.equal(pending.mode, mode);
            const win = await app.browserWindow(canvas);
            assert.equal(await win.evaluate(w=>w.isVisible()), false);
            assert.equal(await canvas.locator("#ac-submitting").count(), 0);
            assert.equal(await selection.count(), 0);
            return pending.id;
        };
        const completeFill = (id, fail) => panel.evaluate(
            ([id, fail]) => require("electron").ipcRenderer.invoke("test:completeFill", id, fail), [id, fail],
        );
        const nextCapture = async () => {
            const previous = canvas;
            const closed = previous.waitForEvent("close");
            const next = app.waitForEvent("window");
            await capture();
            await closed;
            canvas = await next;
            await canvas.waitForFunction(() => document.body.dataset.acReady === "true");
            await isolateWindow(app, canvas, true);
            await canvas.waitForFunction(() => document.querySelector("#draw_free_pencil")?.classList.contains("select"));
            assert.equal(await canvas.locator("#ac-capture-status.ac-error").count(), 0);
        };
        const stalled = await attempt("calculatorCas");
        await nextCapture();
        const failed = await attempt("latex");
        await completeFill(stalled, false);
        const fills = () => panel.evaluate(() => require("electron").ipcRenderer.invoke("test:fills"));
        assert.deepEqual(await fills(), []);
        const canceledArchive = fs.readdirSync(path.join(profile, "archives")).map(day =>
            path.join(profile, "archives", day, stalled, "submission.json")).find(file => fs.existsSync(file));
        assert.equal(JSON.parse(fs.readFileSync(canceledArchive, "utf8")).stage, "canceled");
        await completeFill(failed, true);
        await canvas.waitForFunction(() => document.querySelector("#ac-capture-status")?.textContent.includes("test failure"));
        await nextCapture();
        const successful = await attempt("calculatorDecimal");
        const closed = canvas.waitForEvent("close");
        await completeFill(successful, false);
        await closed;
        assert.deepEqual(await fills(), [failed, successful]);
        console.log("Verified new captures after stalled recognition and failure, canceled archive retention, late result isolation, and a successful next fill");
    } finally {
        await app.evaluate(({app}) => app.exit()).catch(()=>{});
    }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
