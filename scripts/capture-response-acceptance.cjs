const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { prepareProfile, isolateWindow } = require('./acceptance-window.cjs');
const root = process.env.ANNOTATION_EVIDENCE || 'D:/Artifacts/AnnotationCapture/capture-response';
const data = path.join(root, 'response-' + Date.now());
prepareProfile(data, { pressureEnabled: true, whiteboard: { enabled: false } });
let app;
async function main() {
    app = await _electron.launch({
        executablePath: process.env.ANNOTATION_EXE || path.resolve('node_modules/electron/dist/electron.exe'),
        args: [...(process.env.ANNOTATION_EXE ? [] : ['.']), '--userData', data, '--testMode'],
    });
    const panel = await app.firstWindow();
    await panel.waitForSelector('#ac-save-settings');
    await isolateWindow(app, panel);
    await app.evaluate(({ BrowserWindow, ipcMain, nativeImage, screen }) => {
        process.getSystemMemoryInfo = () => ({ free: 8_000_000, swapTotal: 0, swapFree: 0 });
        ipcMain.removeHandler('annotation:screenshots');
        ipcMain.handle('annotation:screenshots', () => {
            const d = screen.getPrimaryDisplay();
            const width = 1440, height = 900;
            return [{ id: d.id, bounds: d.bounds, scaleFactor: 1, png:
                nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 255), { width, height }).toDataURL() }];
        });
        const show = BrowserWindow.prototype.show;
        BrowserWindow.prototype.show = function () {
            if (!this.webContents.getURL().includes('capture.html')) return show.call(this);
            this.setFocusable(false);
            this.setBounds({ ...this.getBounds(), x: -10000 });
            this.showInactive();
        };
        BrowserWindow.prototype.focus = () => {};
        // Keep the first load promise pending after the page itself is ready.
        // A delayed resource must not hold up the renderer's ready signal.
        const load = BrowserWindow.prototype.loadFile;
        BrowserWindow.prototype.loadFile = function (file, ...args) {
            BrowserWindow.prototype.loadFile = load;
            return load.call(this, file, ...args).then(() => new Promise(() => {}));
        };
    });
    const open = () => panel.evaluate(() => require('electron').ipcRenderer.invoke('annotation:capture', 'full'));
    const next = app.waitForEvent('window');
    await open();
    const page = await next;
    await page.waitForFunction(() => document.body.dataset.acReady === 'true');
    const report = await page.evaluate(async () => {
        const canvas = document.querySelector('.upper-canvas');
        const times = [];
        let copied = 0;
        const clone = window.structuredClone;
        window.structuredClone = (value, ...args) => {
            copied += value?.canvas?.objects?.length ?? value?.objects?.length ?? (value?.acPressure ? 1 : 0);
            return clone(value, ...args);
        };
        for (let i = 0; i < 200; i++) {
            const send = (type, j) => canvas.dispatchEvent(new PointerEvent(type, {
                bubbles: true, pointerType: 'pen', pointerId: 8, isPrimary: true, button: 0,
                buttons: type === 'pointerup' ? 0 : 1, pressure: 0.4 + j / 100,
                clientX: 180 + (i % 20) * 40 + j, clientY: 180 + Math.floor(i / 20) * 36 + Math.sin(j / 5) * 9,
            }));
            send('pointerdown', 0);
            for (let j = 1; j < 30; j++) send('pointermove', j);
            const start = performance.now();
            send('pointerup', 30);
            times.push(performance.now() - start);
            if (i % 10 === 9) await new Promise(requestAnimationFrame);
        }
        window.structuredClone = clone;
        const p95 = xs => xs.sort((a,b) => a-b)[Math.ceil(xs.length * .95) - 1];
        return { first50P95: p95(times.slice(0, 50)), last50P95: p95(times.slice(-50)), copied };
    });
    console.log('PEN', report);
    fs.writeFileSync(path.join(root, 'pressure.json'), JSON.stringify(report));
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+y');
    await page.keyboard.press('Control+z');
    await page.mouse.move(290, 400);
    await page.mouse.down();
    await page.mouse.move(310, 410);
    await page.mouse.up();
    const closed = page.waitForEvent('close');
    await page.keyboard.down('Escape');
    await closed;
    const file = fs.readdirSync(data, { recursive: true }).find(f => f.endsWith('annotations.json'));
    const objects = JSON.parse(fs.readFileSync(path.join(data, file))).canvas.objects;
    assert.equal(objects.length, 200);
    assert.equal(objects.filter(o => o.acPressure).length, 199);
    assert.ok(!objects.at(-1).acPressure);
    console.log('ARCHIVE_PASSED');

    // Drop just the first ready signal to reproduce a renderer stuck before clip_init.
    await app.evaluate(({ ipcMain }) => {
        const emit = ipcMain.emit;
        ipcMain.emit = function (channel, event, key, ...rest) {
            if (channel === 'ipc' && key === 'annotation_capture_ready') {
                globalThis.stuckId = event.sender.id;
                ipcMain.emit = emit;
                return true;
            }
            return emit.call(this, channel, event, key, ...rest);
        };
    });
    const started = Date.now();
    await open();
    let recovered;
    while (Date.now() - started < 9600) {
        recovered = app.windows().find(w => w.url().includes('capture.html'));
        if (recovered && await recovered.evaluate(() => document.body?.dataset.acReady === 'true').catch(() => false)) break;
        recovered = undefined;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(recovered, 'one missed renderer handshake must recover without a second shortcut');
    assert.ok(await app.evaluate(({ BrowserWindow }) => globalThis.stuckId &&
        BrowserWindow.getAllWindows().every(w => w.webContents.id !== globalThis.stuckId)));
    console.log('RENDERER_RECOVERED', Date.now() - started);
    assert.equal(report.copied, 200, 'copy each pressure stroke exactly once');
    await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('capture.html'));
        win.emit('unresponsive');
        win.emit('responsive');
        if (win.isDestroyed()) throw Error('editing window was discarded');
    });
    const log = path.join(data, 'capture-events.jsonl');
    await panel.waitForFunction(file => {
        const fs = require('node:fs');
        return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('"reason":"responsive"');
    }, log);
    const events = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(events.map(e => e.reason), ['retry', 'recovered', 'unresponsive', 'responsive']);
    assert.equal(events[0].phase, 'renderer');
    assert.equal(events[0].rendererReady, false);
    assert.equal(events[2].phase, 'editing');
    console.log('RESPONSE_PASSED');
}
main().catch(error => { console.error(error); process.exitCode = 1; })
    .finally(async () => {
        if (!app) return;
        const closed = app.waitForEvent('close', { timeout: 90000 });
        await app.evaluate(({ app }) => { setTimeout(() => app.exit(), 0); });
        await closed;
    });
