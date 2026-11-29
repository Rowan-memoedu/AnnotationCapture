const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { prepareProfile } = require("../../scripts/acceptance-window.cjs");

async function waitFor(read, message) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
        const value = read();
        if (value) return value;
        await delay(150);
    }
    throw Error(message);
}

async function stopOwnedInstances(exe, profile, archive) {
    // Limit cleanup to the executable carrying both unique arguments of this run.
    const marker = `--userData ${profile} --archiveRoot ${archive} --testMode`;
    const processes = execFileSync(
        "/bin/ps",
        ["-axww", "-o", "pid=,command="],
        { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
    );
    for (const line of processes.split("\n")) {
        const entry = /^\s*(\d+) (.+)$/.exec(line);
        if (entry?.[2].startsWith(`${exe} `) && entry[2].includes(marker)) {
            const pid = Number(entry[1]);
            try {
                process.kill(pid, "SIGTERM");
            } catch (error) {
                if (error.code !== "ESRCH") throw error;
            }
            await waitFor(() => {
                try {
                    process.kill(pid, 0);
                    return false;
                } catch (error) {
                    if (error.code === "ESRCH") return true;
                    throw error;
                }
            }, `Test instance still running with its temporary profile at ${profile}`);
        }
    }
}

async function main() {
    assert.equal(process.platform, "darwin");
    const exe = process.env.ANNOTATION_EXE;
    assert.ok(
        exe && path.isAbsolute(exe),
        "Set ANNOTATION_EXE to the installed Mac executable",
    );
    const bundle = path.resolve(path.dirname(exe), "../..");
    assert.equal(exe, path.join(bundle, "Contents/MacOS/AnnotationCapture"));
    const profile = fs.mkdtempSync(
        path.join(fs.realpathSync(os.tmpdir()), "ac-installed-screen-"),
    );
    const archive = path.join(profile, "Archive");
    const portFile = path.join(profile, "browser", "DevToolsActivePort");
    prepareProfile(profile, {
        whiteboard: { enabled: false, autoOpen: false },
    });
    let browser, ownedPanel;
    try {
        // LaunchServices gives this instance the same permission identity as opening the app in Finder.
        execFileSync("/usr/bin/open", [
            "-n",
            "-g",
            "-j",
            "-a",
            bundle,
            "--args",
            "--remote-debugging-address=127.0.0.1",
            "--remote-debugging-port=0",
            "--userData",
            profile,
            "--archiveRoot",
            archive,
            "--testMode",
        ]);
        const endpoint = await waitFor(() => {
            if (!fs.existsSync(portFile)) return;
            const [port, route] = fs
                .readFileSync(portFile, "utf8")
                .trim()
                .split(/\r?\n/);
            if (
                /^\d+$/.test(port) &&
                /^\/devtools\/browser\/[a-f\d-]+$/i.test(route || "")
            )
                return `ws://127.0.0.1:${port}${route}`;
        }, "The test instance did not open its local debugging port");
        browser = await chromium.connectOverCDP(endpoint, { timeout: 15000 });
        const panel = await waitFor(
            () =>
                browser
                    .contexts()[0]
                    ?.pages()
                    .find((page) =>
                        new URL(page.url()).pathname.endsWith(
                            "/annotation.html",
                        ),
                    ),
            "The test instance did not open its control panel",
        );
        await panel.waitForSelector("#ac-save-settings", { timeout: 15000 });
        const state = await panel.evaluate(async () => {
            const { config } =
                await require("electron").ipcRenderer.invoke(
                    "annotation:state",
                );
            return { version: config.version, archive: config.archiveRoot };
        });
        assert.equal(
            state.archive,
            archive,
            "Expected the isolated test profile",
        );
        ownedPanel = panel;
        const displays = Number(
            execFileSync(
                "/usr/bin/osascript",
                [
                    "-l",
                    "JavaScript",
                    "-e",
                    'ObjC.import("AppKit"); $.NSScreen.screens.count',
                ],
                { encoding: "utf8" },
            ),
        );
        const frames = await panel.evaluate(async () => {
            const { ipcRenderer, nativeImage } = require("electron");
            const screens = await ipcRenderer.invoke("annotation:screenshots");
            return screens.map((screen) => {
                const image = nativeImage.createFromDataURL(screen.png);
                const pixels = image.toBitmap();
                let min = 255,
                    max = 0;
                for (let i = 0; i < pixels.length; i += 4 * 127) {
                    const brightness =
                        (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
                    min = Math.min(min, brightness);
                    max = Math.max(max, brightness);
                }
                return { ...image.getSize(), nonblank: max - min > 12 };
            });
        });
        assert.ok(
            displays > 0 && frames.length === displays,
            "Expected a frame for every display",
        );
        assert.ok(
            frames.every((f) => f.width > 1 && f.height > 1) &&
                frames.some((f) => f.nonblank),
            "Expected a nonblank desktop in the unlocked Mac session",
        );
        console.log(
            JSON.stringify({ version: state.version, displays, frames }),
        );
    } finally {
        if (ownedPanel) {
            await ownedPanel
                .evaluate(() =>
                    require("electron").ipcRenderer.invoke("annotation:quit"),
                )
                .catch(() => {});
        }
        if (browser) await browser.close();
        await stopOwnedInstances(exe, profile, archive);
        fs.rmSync(profile, { recursive: true, force: true });
    }
}

main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
