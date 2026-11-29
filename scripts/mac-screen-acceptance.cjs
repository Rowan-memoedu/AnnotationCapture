const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { prepareProfile } = require("./acceptance-window.cjs");

async function main() {
    const executablePath = process.env.ANNOTATION_EXE;
    assert.equal(process.platform, "darwin");
    assert.ok(executablePath && path.isAbsolute(executablePath));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ac-permission-"));
    prepareProfile(profile, { whiteboard: { enabled: false, autoOpen: false } });
    const app = await _electron.launch({ executablePath, args: ["--testMode", "--userData", profile] });
    try {
        const page = await app.firstWindow();
        await page.waitForSelector("#ac-save-settings");
        const before = await app.evaluate(({ app, systemPreferences, screen }) => ({
            version: app.getVersion(), arch: process.arch,
            permission: systemPreferences.getMediaAccessStatus("screen"),
            displays: screen.getAllDisplays().map(d => ({ width: d.size.width, height: d.size.height, scale: d.scaleFactor })),
        }));
        console.log(JSON.stringify(before));
        // Use only capture dimensions as evidence; keep desktop pixels in process memory.
        const captured = await page.evaluate(async () => {
            const { ipcRenderer, nativeImage } = require("electron");
            const frames = await ipcRenderer.invoke("annotation:screenshots");
            return frames.map(frame => nativeImage.createFromDataURL(frame.png).getSize());
        });
        const permission = await app.evaluate(({ systemPreferences }) => systemPreferences.getMediaAccessStatus("screen"));
        console.log(JSON.stringify({ captureDimensions: captured, permission }));
        assert.equal(permission, "granted", "Allow Screen & System Audio Recording for the installed AnnotationCapture app");
        assert.equal(captured.length, before.displays.length);
        assert.ok(captured.every(d => d.width > 1 && d.height > 1));
    } finally {
        await app.close();
    }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
