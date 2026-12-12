const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { isolateWindow, prepareProfile } = require("./acceptance-window.cjs");

async function main() {
    const root = process.env.ANNOTATION_EVIDENCE;
    assert.ok(root, "Set ANNOTATION_EVIDENCE to an isolated test output directory");
    fs.mkdirSync(root, { recursive: true });
    const profile = fs.mkdtempSync(path.join(root, "profile-"));
    prepareProfile(profile, { whiteboard: { enabled: false } });
    const executable = process.env.ANNOTATION_EXE || require("electron");
    const args = [
        ...(process.env.ANNOTATION_EXE ? [] : [path.resolve(__dirname, "..")]),
        "--userData", profile, "--testMode",
    ];
    const requests = [];
    const recognized = "OCR fixture text";
    const server = http.createServer(async (request, response) => {
        response.setHeader("Content-Type", "application/json");
        if (request.url === "/login" || request.url === "/session") {
            response.end(JSON.stringify({
                token: "T".repeat(43),
                accountId: "fixture",
                label: "Fixture",
                providerReady: true,
            }));
        } else if (request.url === "/recognize") {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            const input = JSON.parse(Buffer.concat(chunks));
            requests.push(input);
            response.end(JSON.stringify({
                latex: recognized, model: "ocr-fixture", detectedType: "text",
                provider: input.provider,
            }));
        } else {
            response.writeHead(404).end("{}");
        }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const env = {
        ...process.env,
        ANNOTATION_SERVICE_URL: `http://127.0.0.1:${server.address().port}`,
    };
    let app;
    async function launch(extra = []) {
        app = await _electron.launch({
            executablePath: executable, args: [...args, ...extra], env,
        });
        return app.firstWindow();
    }
    async function finish() {
        if (!app) return;
        const exited = once(app.process(), "exit");
        await app.evaluate(({ app }) => app.exit());
        await exited;
        app = undefined;
    }
    async function forward(extra) {
        const opened = app.waitForEvent("window");
        const child = spawn(executable, [...args, ...extra], {
            env, windowsHide: true, stdio: "ignore",
        });
        assert.deepEqual(await once(child, "exit"), [0, null]);
        return opened;
    }
    async function capturePage(page, size) {
        await page.waitForFunction(() =>
            document.querySelector("#ac-completion") &&
            document.body.dataset.acReady === "true"
        );
        await isolateWindow(app, page);
        assert.match(page.url(), /capture\.html$/);
        assert.equal(await page.locator("#draw_free_pencil").evaluate(
            (button) => button.classList.contains("select"),
        ), false);
        if (size) {
            assert.deepEqual(await page.locator("#main_photo").evaluate((canvas) => ({
                width: canvas.width, height: canvas.height,
                pixel: [...canvas.getContext("2d").getImageData(0, 0, 1, 1).data],
            })), { width: size[0], height: size[1], pixel: [23, 70, 200, 255] });
        }
    }
    try {
        const panel = await launch();
        await panel.waitForSelector("#ac-invite-code");
        await isolateWindow(app, panel);
        await panel.locator("#ac-invite-code").fill("AC-controlled-fixture");
        await panel.locator("#ac-login").click();
        await panel.waitForFunction(() =>
            document.querySelector("#ac-login-status").textContent.includes("识别服务可用")
        );
        // Electron test desktops share the Windows clipboard. Swap its text port
        // so the OCR test never writes to the user's actual clipboard.
        await app.evaluate(({ clipboard }) => {
            let text = "";
            clipboard.readText = () => text;
            clipboard.writeText = (value) => { text = value; };
        });

        const size = [440, 300];
        const fixture = path.join(profile, "image with spaces.png");
        const png = await panel.evaluate(([width, height]) => {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext("2d");
            context.fillStyle = "#1746c8";
            context.fillRect(0, 0, width, height);
            return canvas.toDataURL().split(",")[1];
        }, size);
        fs.writeFileSync(fixture, Buffer.from(png, "base64"));

        const warm = await forward(["--ocr", "--input", fixture]);
        try {
            await capturePage(warm, size);
        } catch (error) {
            const { captureNotice } = await panel.evaluate(() =>
                require("electron").ipcRenderer.invoke("annotation:state")
            );
            throw new Error(captureNotice || "OCR canvas did not load", { cause: error });
        }
        if (["win32", "darwin"].includes(process.platform)) {
            const quit = spawn(executable, [...args, "--quit-for-update"], {
                env, windowsHide: true, stdio: "ignore",
            });
            assert.deepEqual(await once(quit, "exit"), [0, null]);
            await capturePage(warm, size);
            assert.equal(app.process().exitCode, null, "CLI quit closed an active capture");
        }
        const selection = await warm.locator("#clip_photo").evaluate((canvas) => {
            const box = canvas.getBoundingClientRect();
            const points = [[0.25, 0.4], [0.75, 0.75]].map(([x, y]) => [
                Math.round(box.x + box.width * x),
                Math.round(box.y + box.height * y),
            ]);
            return points.map(([x, y]) => ({
                x, y, hit: document.elementFromPoint(x, y)?.id,
            }));
        });
        assert.equal(selection[0].hit, "clip_photo", JSON.stringify(selection));
        const closed = warm.waitForEvent("close", { timeout: 12000 });
        await warm.mouse.move(selection[0].x, selection[0].y);
        await warm.mouse.down();
        await warm.mouse.move(selection[1].x, selection[1].y, { steps: 6 });
        await warm.mouse.up();
        try {
            await closed;
        } catch (error) {
            const status = await warm.locator("#ac-capture-status").textContent();
            throw new Error(status || "OCR selection did not finish", { cause: error });
        }
        let job;
        for (let attempt = 0; attempt < 100; attempt++) {
            const { jobs } = await panel.evaluate(() =>
                require("electron").ipcRenderer.invoke("annotation:state")
            );
            job = jobs[0];
            if (["copied", "review", "error"].includes(job?.status)) break;
            await delay(100);
        }
        assert.equal(job?.status, "copied", job?.message);
        assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), recognized);
        const card = panel.locator(`[data-job-id="${job.id}"]`);
        const status = card.getByRole("status");
        await status.filter({ hasText: "识别结果已复制到剪贴板" }).waitFor();
        const edited = "Edited OCR fixture";
        const edit = card.locator("summary");
        if (await edit.count()) await edit.click();
        await card.locator("textarea").fill(edited);
        await app.evaluate(({ clipboard }) => clipboard.writeText("External replacement"));
        await panel.evaluate(() => window.dispatchEvent(new Event("focus")));
        await status.filter({ hasText: "当前剪贴板中没有此结果" }).waitFor();
        assert.equal(await card.locator("textarea").inputValue(), edited);
        await card.getByRole("button", { name: "复制公式" }).click();
        await status.filter({ hasText: "公式已复制到剪贴板" }).waitFor();
        assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), edited);
        assert.equal(requests.length, 1);
        assert.equal(requests[0].outputFormat, "auto");
        const crop = await app.evaluate(({ nativeImage }, png) =>
            nativeImage.createFromDataURL(png).getSize(), requests[0].png
        );
        assert.ok(crop.width > 1 && crop.width < size[0] &&
            crop.height > 1 && crop.height < size[1], "Only the selected region was sent");
        console.log("PASS warm --ocr --input, cropped PNG, shared recognition and clipboard delivery");
        await finish();

        await capturePage(await launch(["--ocr", "--input", fixture]), size);
        console.log("PASS cold --ocr --input uses the same canvas and pixels");
        await finish();

        const background = await launch();
        await background.waitForSelector("#ac-save-settings");
        await isolateWindow(app, background);
        // A non-interactive Windows test desktop cannot provide a native frame.
        // Supply one at the screen boundary and keep the actual canvas and CLI.
        await app.evaluate(({ ipcMain, screen }, { png, size }) => {
            ipcMain.removeHandler("annotation:screenshots");
            ipcMain.handle("annotation:screenshots", () => [{
                id: screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id,
                bounds: { x: 0, y: 0, width: size[0], height: size[1] },
                scaleFactor: 1,
                png: `data:image/png;base64,${png}`,
            }]);
        }, { png, size });
        await capturePage(await forward(["--ocr"]), size);
        console.log("PASS warm --ocr uses the screen source and the same canvas");
    } finally {
        try {
            await finish();
        } finally {
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
        }
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
