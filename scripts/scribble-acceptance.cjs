const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { isolateWindow, prepareProfile } = require("./acceptance-window.cjs");

const root = process.env.ANNOTATION_EVIDENCE || "D:/Artifacts/AnnotationCapture/scribble-erase";
const profile = path.join(root, `profile-${Date.now()}`);
prepareProfile(profile, { whiteboard: { enabled: false } });

const near = [
    [[0, 0], [28, 0], [28, 38], [0, 38], [0, 0]],
    [[0, 18], [28, 18]],
];
const target = [[[74, 0], [74, 38]]];
const far = near.map(stroke => stroke.map(([x, y]) => [x + 103, y]));
const rub = [[62, 17], [88, 20], [62, 23], [88, 26], [62, 29], [88, 32]];
const neighbor = [...near, [[92, 11], [99, 20], [102, 9], [97, 34]], ...far];

async function draw(page, origin, paths, pointerType = "mouse") {
    if (pointerType === "mouse") {
        for (const stroke of paths) {
            const absolute = stroke.map(([x, y]) => [x + origin[0], y + origin[1]]);
            await page.mouse.move(...absolute[0]);
            await page.mouse.down();
            for (const [x, y] of absolute.slice(1)) await page.mouse.move(x, y, { steps: 4 });
            await page.mouse.up();
        }
        return;
    }
    const session = await page.context().newCDPSession(page);
    try {
        for (const stroke of paths) {
            const absolute = stroke.map(([x, y]) => [x + origin[0], y + origin[1]]);
            const send = (type, [x, y]) => session.send("Input.dispatchMouseEvent", {
                type, x, y, pointerType,
                button: type === "mouseMoved" ? "none" : "left",
                buttons: type === "mouseReleased" ? 0 : 1,
                force: type === "mouseReleased" ? 0 : 0.5,
            });
            await send("mousePressed", absolute[0]);
            for (let i = 1; i < absolute.length; i++) {
                const [x, y] = absolute[i - 1];
                const [endX, endY] = absolute[i];
                for (const fraction of [0.25, 0.5, 0.75, 1]) {
                    await send("mouseMoved", [x + (endX - x) * fraction, y + (endY - y) * fraction]);
                }
            }
            await send("mouseReleased", absolute.at(-1));
        }
    } finally {
        await session.detach();
    }
}

async function ink(page, selector, origin) {
    return page.locator(selector).evaluate((canvas, [left, top]) => {
        const box = canvas.getBoundingClientRect();
        const sx = canvas.width / box.width;
        const sy = canvas.height / box.height;
        const pixelsIn = (x, y, width, height) => {
            const pixels = canvas.getContext("2d").getImageData(
                Math.round((left - box.left + x) * sx),
                Math.round((top - box.top + y) * sy),
                Math.max(1, Math.round(width * sx)),
                Math.max(1, Math.round(height * sy)),
            ).data;
            let count = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i + 3] > 80 && pixels[i] > pixels[i + 1] + 40) count++;
            }
            return count;
        };
        return {
            before: pixelsIn(-4, -4, 36, 47),
            target: pixelsIn(38, -4, 52, 47),
            after: pixelsIn(90, -4, 46, 47),
        };
    }, origin);
}

async function checkClipboard(page, editor) {
    await editor.getByRole("button", { name: "清屏", exact: true }).click();
    const canvas = editor.locator("#board");
    const { x, y } = await canvas.boundingBox();
    const origin = [x + 200, y + 180];
    await editor.getByRole("button", { name: "画笔", exact: true }).click();
    await draw(page, origin, target);
    await editor.getByRole("button", { name: "套索", exact: true }).click();
    await draw(page, origin, [[[50, -20], [120, -20], [120, 70], [50, 70], [50, -20]]]);
    const deleteSelection = editor.getByRole("button", { name: "删除所选", exact: true });
    const paint = () => canvas.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
    const bitmap = () => canvas.evaluate(layer => layer.toDataURL());
    const inkAt = ([left, top]) => canvas.evaluate((layer, [offsetX, offsetY]) => {
        const box = layer.getBoundingClientRect();
        const sx = layer.width / box.width;
        const sy = layer.height / box.height;
        const pixels = layer.getContext('2d').getImageData(Math.round((offsetX - 4) * sx),
            Math.round((offsetY - 4) * sy), Math.ceil(12 * sx), Math.ceil(47 * sy)).data;
        return pixels.some((value, index) => index % 4 === 1 && value < 100 && pixels[index - 1] > value + 40);
    }, [left - x, top - y]);
    await paint();
    assert.equal(await deleteSelection.isEnabled(), true);
    const before = await bitmap();
    await page.keyboard.press("Control+c");
    assert.equal(await bitmap(), before);
    await page.keyboard.press("Control+x");
    await paint();
    assert.equal(await deleteSelection.isDisabled(), true);
    assert.notEqual(await bitmap(), before);
    assert.equal(await inkAt([origin[0] + 74, origin[1]]), false);
    const destination = [origin[0] + 235, origin[1] + 140];
    await page.mouse.click(...destination);
    await page.keyboard.press("Control+v");
    await paint();
    assert.equal(await deleteSelection.isEnabled(), true);
    assert.notEqual(await bitmap(), before);
    await page.keyboard.press("Escape");
    await paint();
    assert.equal(await inkAt(destination), true);
    assert.equal(await inkAt([origin[0] + 74, origin[1]]), false);
    await page.keyboard.press("Control+z");
    await paint();
    assert.equal(await deleteSelection.isDisabled(), true);
    await page.keyboard.press("Control+Shift+z");
    await paint();
    assert.equal(await canvas.evaluate(layer => {
        const pixels = layer.getContext("2d").getImageData(0, 0, layer.width, layer.height).data;
        return pixels.some((value, index) => index % 4 === 1 && value < 100 && pixels[index - 1] > value + 40);
    }), true);
}

async function checkSurface(page, selector, origin, pointerType, redo) {
    await page.waitForFunction(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await draw(page, origin, neighbor, pointerType);
    await draw(page, origin, target, pointerType);
    await page.waitForFunction(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const before = await ink(page, selector, origin);
    assert.ok(before.before && before.target && before.after, JSON.stringify(before));
    await draw(page, origin, [rub], pointerType);
    const erased = { ...before, target: 0 };
    const waitForInk = async expected => {
        for (let attempt = 0; attempt < 30; attempt++) {
            const actual = await ink(page, selector, origin);
            // Fabric rehydrates antialiased paths on undo/redo.
            if (Object.keys(expected).every(key => expected[key] === 0
                ? actual[key] === 0
                : Math.abs(actual[key] - expected[key]) <= expected[key] * 0.15))
                return;
            await page.waitForTimeout(50);
        }
        assert.deepEqual(await ink(page, selector, origin), expected);
    };
    await waitForInk(erased);
    await page.keyboard.press("Control+z");
    await waitForInk(before);
    await page.keyboard.press(redo);
    await waitForInk(erased);
}

async function run() {
    const exe = process.env.ANNOTATION_EXE;
    const app = await _electron.launch({
        executablePath: exe || path.resolve("node_modules/electron/dist/electron.exe"),
        args: [...(exe ? [] : ["."]), "--userData", profile, "--testMode"],
        timeout: 30_000,
    });
    const errors = [];
    try {
        const panel = await app.firstWindow();
        await panel.waitForSelector("#ac-scribble-enabled:checked");
        await isolateWindow(app, panel);
        await app.evaluate(({ ipcMain, screen, nativeImage }) => {
            ipcMain.removeHandler("annotation:screenshots");
            ipcMain.handle("annotation:screenshots", () => screen.getAllDisplays().map(display => {
                const width = Math.round(display.size.width * display.scaleFactor);
                const height = Math.round(display.size.height * display.scaleFactor);
                const png = nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 255), { width, height }).toDataURL();
                return { id: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor, png };
            }));
        });
        async function capturePage() {
            const opened = app.waitForEvent("window");
            await panel.evaluate(() => require("electron").ipcRenderer.invoke("annotation:capture", "full"));
            const capture = await opened;
            capture.on("pageerror", error => errors.push(String(error)));
            await capture.waitForFunction(() => document.body.dataset.acReady === "true");
            await isolateWindow(app, capture);
            return capture;
        }
        const capture = await capturePage();
        await checkSurface(capture, "#draw_photo", [415, 320], "pen", "Control+y");
        await capture.locator("#ac-whiteboard").click();
        await capture.locator("#ac-whiteboard-adjust").click();
        await checkSurface(capture, "#draw_photo", [415, 420], "mouse", "Control+y");
        const closed = capture.waitForEvent("close");
        await capture.keyboard.press("Escape");
        await closed;
        const archive = path.join(profile, "Archive");
        const records = fs.readdirSync(archive, { recursive: true }).filter(file => path.basename(file) === "annotations.json");
        assert.equal(records.length, 1);
        const recorded = JSON.parse(fs.readFileSync(path.join(archive, records[0]), "utf8"));
        assert.equal(recorded.canvas.objects.filter(object => object.acPressure).length, neighbor.length);
        assert.equal(recorded.canvas.objects.filter(object => object.acPenPoints).length, neighbor.length);
        assert.ok(recorded.canvas.objects.some(object => object.acWhiteboard));

        const formula = await capturePage();
        await formula.locator('#ac-formula-pen').click();
        assert.equal(await formula.locator('#ac-scribble-enabled-capture').isChecked(), true);
        await checkSurface(formula, "#draw_photo", [415, 320], "pen", "Control+y");
        const formulaClosed = formula.waitForEvent("close");
        await formula.keyboard.press("Escape");
        await formulaClosed;
        const [formulaFile] = fs.readdirSync(archive, { recursive: true })
            .filter(file => path.basename(file) === "annotations.json" && !records.includes(file));
        const formulaInk = JSON.parse(fs.readFileSync(path.join(archive, formulaFile), "utf8")).canvas.objects;
        assert.equal(formulaInk.length, neighbor.length);
        assert.ok(formulaInk.every(object => object.acInk && object.acPressure));

        const whiteboardHtml = path.resolve(exe ? path.join(path.dirname(exe), "resources", "app.asar") : ".", "out/renderer/whiteboard.html");
        const [board] = await Promise.all([
            app.waitForEvent("window"),
            app.evaluate(({ BrowserWindow }, entry) => {
                const window = new BrowserWindow({ x: -10000, width: 1150, height: 850, focusable: false });
                void window.loadFile(entry);
            }, whiteboardHtml),
        ]);
        board.on("pageerror", error => errors.push(String(error)));
        await board.waitForSelector('#tools button[aria-pressed="true"]');
        await isolateWindow(app, board);
        await checkSurface(board, "#board", [415, 320], "mouse", "Control+Shift+z");
        const toggle = board.getByRole("button", { name: "涂抹删除", exact: true });
        await toggle.click();
        assert.equal(await toggle.getAttribute("aria-pressed"), "false");
        await draw(board, [415, 320], target);
        await draw(board, [415, 320], [rub]);
        assert.ok((await ink(board, "#board", [415, 320])).target > 0);
        await checkClipboard(board, board);
        const website = process.env.ANNOTATION_WEB_EXPORT;
        if (website) {
            await board.goto("data:text/html,<!doctype html><html><body></body></html>");
            await board.evaluate(source => {
                const frame = document.createElement("iframe");
                frame.sandbox = "allow-scripts";
                frame.style.cssText = "width:100%;height:780px;border:0";
                const channel = new MessageChannel();
                channel.port1.onmessage = ({data}) => {
                    if (data.ready === 1) document.body.dataset.editorReady = "true";
                };
                frame.addEventListener("load", () => frame.contentWindow.postMessage(
                    {type: "annotation-whiteboard:v1"}, "*", [channel.port2]
                ), {once: true});
                frame.srcdoc = source;
                document.body.append(frame);
            }, fs.readFileSync(website, "utf8"));
            await board.waitForFunction(() => document.body.dataset.editorReady === "true");
            await checkClipboard(board, board.frameLocator("iframe"));
        }
        assert.deepEqual(errors, []);
        const report = { passed: true, adjacentStrokePreserved: true, capturePen: true, formulaPen: true, quickWhiteboardMouse: true, standaloneMouse: true, standaloneClipboard: true, websiteSandboxClipboard: !!website, archive: true, undoRedo: true, disable: true, hardwarePenTested: false };
        fs.writeFileSync(path.join(root, "scribble-desktop.json"), JSON.stringify(report, null, 2));
        console.log(JSON.stringify(report));
    } finally {
        await app.close();
    }
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
