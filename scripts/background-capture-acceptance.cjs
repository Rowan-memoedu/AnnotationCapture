const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { uIOhook, UiohookKey } = require('uiohook-napi');
const { prepareProfile } = require('./acceptance-window.cjs');

const root = process.env.ANNOTATION_EVIDENCE || 'D:/Artifacts/AnnotationCapture/background-capture';
const capturePage = page => page.url().endsWith('/capture.html');
const strokes = 96;
const pressureCase = process.argv.includes('--pressure');
const timeoutCase = process.argv.includes('--timeouts');

async function verifyToolbarCursor(page) {
    return page.evaluate(async () => {
        const canvas = document.querySelector('.upper-canvas');
        const control = document.querySelector('#draw_free');
        const canvasAtRest = getComputedStyle(canvas).cursor;
        const controlAtRest = getComputedStyle(control).cursor;
        const bounds = canvas.getBoundingClientRect();
        canvas.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
        canvas.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, clientX: bounds.left + bounds.width / 2,
            clientY: bounds.top + bounds.height / 2, movementX: 1,
        }));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const guide = [...document.querySelectorAll('.ac-cursor-guide')];
        const visible = line => line.offsetWidth > 0 && line.offsetHeight > 0;
        const guideOnCanvas = guide.some(visible);
        control.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
        return { canvasAtRest, controlAtRest, guideOnCanvas, guideImmediatelyHidden: guide.length === 4 && !guide.some(visible) };
    });
}

async function waitFor(check, timeout = 10000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const value = await check();
        if (value) return value;
        await delay(50);
    }
    throw Error('Timed out waiting for first capture');
}

async function drawStrokes(page) {
    return page.locator('.upper-canvas').evaluate((canvas, count) => {
        const bounds = canvas.getBoundingClientRect();
        let historyCopies = 0;
        const clone = window.structuredClone;
        window.structuredClone = (value, options) => {
            historyCopies += value?.canvas?.objects?.length ?? value?.objects?.length ?? (value?.acPressure ? 1 : 0);
            return clone(value, options);
        };
        const sample = (type, x, y, pressure) => canvas.dispatchEvent(new PointerEvent(type, {
            bubbles: true, cancelable: true, pointerId: 7, pointerType: 'pen', isPrimary: true,
            button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1,
            clientX: x, clientY: y, pressure,
        }));
        const started = performance.now();
        try {
            for (let i = 0; i < count; i++) {
                const x = bounds.x + bounds.width * (0.2 + (i % 8) * 0.075);
                const y = bounds.y + bounds.height * (0.18 + Math.floor(i / 8) * 0.045);
                sample('pointerdown', x, y, 0.2);
                for (let p = 1; p <= 18; p++)
                    sample('pointermove', x + p * 2, y + Math.sin(p / 4) * 6, 0.2 + p * 0.03);
                sample('pointerup', x + 36, y - 5, 0);
            }
            return { strokes: count, historyCopies, drawMs: performance.now() - started };
        } finally {
            window.structuredClone = clone;
        }
    }, strokes);
}

async function run(slowSettings) {
    const profile = fs.mkdtempSync(path.join(root, slowSettings ? 'delayed-' : 'normal-'));
    prepareProfile(profile, { whiteboard: { enabled: false } });
    fs.writeFileSync(path.join(profile, 'config.json'), JSON.stringify({
        框选: { 参考线: { 光标: true } },
    }));
    const executable = process.env.ANNOTATION_EXE || path.resolve('node_modules/electron/dist/electron.exe');
    const app = await _electron.launch({
        executablePath: executable,
        cwd: process.env.ANNOTATION_EXE ? path.dirname(executable) : process.cwd(),
        args: [...(process.env.ANNOTATION_EXE ? [] : ['.']), '--background', '--testMode', '--warmCapture', '--userData', profile],
    });
    try {
        const initial = await app.evaluate(({ app, BrowserWindow, globalShortcut, ipcMain, dialog }, { slow, pressure, timeouts }) => {
            const isCapture = win => win.webContents.getURL().endsWith('/capture.html');
            const windows = BrowserWindow.getAllWindows();
            const settingsDelay = new Int32Array(new SharedArrayBuffer(4));
            globalThis.result = { phase: 'waiting', settingsRequests: 0, frameRequests: 0 };
            if (timeouts) {
                process.getSystemMemoryInfo = () => ({ total: 32_000_000, free: 8_000_000, swapTotal: 48_000_000, swapFree: 12_000_000 });
                globalThis.stalledFrames = [];
            }
            if (pressure) {
                process.getSystemMemoryInfo = () => ({ total: 32_000_000, free: 600_000, swapTotal: 70_000_000, swapFree: 1_400_000 });
                windows.filter(win => !win.isVisible()).forEach(win => win.destroy());
                globalThis.result.rendererLoads = 0;
                const load = BrowserWindow.prototype.loadFile;
                BrowserWindow.prototype.loadFile = async function (file, ...args) {
                    if (!file.endsWith('capture.html')) return load.call(this, file, ...args);
                    globalThis.result.rendererLoads++;
                    await new Promise(resolve => setTimeout(resolve, 6500));
                    if (this.isDestroyed()) throw Error('Delayed capture window was destroyed');
                    return load.call(this, file, ...args);
                };
            }
            if (slow) {
                // Exercise renderer creation with the tray and shortcuts ready.
                windows.filter(isCapture).forEach(win => win.destroy());
                ipcMain.prependListener('store', (event, message) => {
                    if (message.type !== 'get' && message.type !== 'getAll') return;
                    if (!event.sender.getURL().endsWith('/capture.html')) return;
                    globalThis.result.settingsRequests++;
                    Atomics.wait(settingsDelay, 0, 0, 70);
                });
            }
            const screenshots = ipcMain._invokeHandlers.get('annotation:screenshots');
            ipcMain.removeHandler('annotation:screenshots');
            ipcMain.handle('annotation:screenshots', async (...args) => {
                globalThis.result.frameRequests++;
                if (timeouts && globalThis.stalledFrames.length < 2) {
                    return new Promise(resolve => globalThis.stalledFrames.push({ resolve, id: args[0].sender.id }));
                }
                const frames = await screenshots(...args);
                globalThis.result.native = frames.every(frame => !!frame.rgba);
                return frames;
            });
            ipcMain.removeHandler('annotation:archive');
            ipcMain.handle('annotation:archive', (_event, input) => {
                globalThis.result.archivedObjects = input.annotations.canvas.objects.length;
                return { id: input.id };
            });
            dialog.showMessageBox = async () => {
                globalThis.result.phase = 'error-dialog';
                return { response: 0, checkboxChecked: false };
            };
            const focus = BrowserWindow.prototype.focus;
            BrowserWindow.prototype.show = function () {
                if (!isCapture(this)) return;
                this.setBounds({ ...this.getBounds(), x: -10000 });
                this.setFocusable(false);
                this.showInactive();
                globalThis.result.phase = 'shown';
                globalThis.result.openMs = performance.now() - globalThis.requestAt;
            };
            BrowserWindow.prototype.focus = function () {
                if (!isCapture(this)) return focus.call(this);
            };
            return {
                version: app.getVersion(),
                registered: globalShortcut.isRegistered('Alt+F14'),
                trayOnly: windows.every(win => win.isDestroyed() || (!win.isVisible() && isCapture(win))),
            };
        }, { slow: slowSettings, pressure: pressureCase, timeouts: timeoutCase });
        assert.ok(initial.registered && initial.trayOnly, JSON.stringify(initial));
        await app.evaluate(() => { globalThis.requestAt = performance.now(); });
        uIOhook.keyTap(UiohookKey.F14, [UiohookKey.Alt]);
        if (pressureCase) {
            await delay(4600);
            const waiting = await app.evaluate(async ({ ipcMain }) => {
                const state = await ipcMain._invokeHandlers.get('annotation:state')({ sender: { getURL: () => 'file://fixture' } });
                return { ...globalThis.result, captureNotice: state.captureNotice };
            });
            console.log('PRESSURE_WAITING', JSON.stringify(waiting));
            assert.equal(waiting.phase, 'waiting');
            assert.equal(waiting.rendererLoads, 1);
            assert.match(waiting.captureNotice, /正在准备截图/);
        }
        let timeoutDiagnostic;
        if (timeoutCase) {
            const terminal = await waitFor(() => app.evaluate(async ({ app, BrowserWindow, ipcMain }) => {
                const state = await ipcMain._invokeHandlers.get('annotation:state')({ sender: { getURL: () => 'file://fixture' } });
                if (!state.captureNotice?.includes('截图等待超时')) return;
                const fs = process.getBuiltinModule('node:fs');
                const path = process.getBuiltinModule('node:path');
                const file = path.join(app.getPath('userData'), 'last-capture-startup-error.json');
                if (!fs.existsSync(file) || !fs.statSync(file).size) return;
                return {
                    phase: globalThis.result.phase,
                    panelOpened: BrowserWindow.getAllWindows().some(win => win.webContents.getURL().endsWith('/annotation.html')),
                    attempts: globalThis.stalledFrames.map(frame => frame.id),
                    diagnostic: JSON.parse(fs.readFileSync(file, 'utf8')),
                };
            }), 25_000);
            console.log('TERMINAL_TIMEOUT', JSON.stringify(terminal));
            assert.equal(terminal.phase, 'waiting', 'A terminal failure does not open a modal');
            assert.equal(terminal.panelOpened, false, 'A tray-only failure does not open settings');
            assert.equal(new Set(terminal.attempts).size, 2);
            assert.equal(terminal.diagnostic.reason, 'timeout');
            assert.equal(terminal.diagnostic.phase, 'frame');
            timeoutDiagnostic = terminal.diagnostic;
            await app.evaluate(() => {
                globalThis.result.frameRequests = 0;
                globalThis.requestAt = performance.now();
                for (const frame of globalThis.stalledFrames) frame.resolve([]);
            });
            uIOhook.keyTap(UiohookKey.F14, [UiohookKey.Alt]);
        }
        const result = await waitFor(async () => {
            const state = await app.evaluate(() => globalThis.result);
            return state.phase !== 'waiting' && state;
        }, 16000);
        console.log('BACKGROUND_CAPTURE', JSON.stringify({ slowSettings, ...initial, ...result }));
        assert.equal(result.phase, 'shown');
        assert.equal(result.frameRequests, 1);
        assert.equal(result.native, true);
        if (pressureCase) assert.equal(result.rendererLoads, 1);
        if (slowSettings) assert.equal(result.settingsRequests, 1);
        const page = await waitFor(() => app.windows().find(capturePage));
        await page.waitForFunction(() => document.body.dataset.acReady === 'true');
        const cursor = slowSettings || pressureCase || timeoutCase ? undefined : await verifyToolbarCursor(page);
        if (cursor) {
            assert.equal(cursor.canvasAtRest, 'none');
            assert.match(cursor.controlAtRest, /^(auto|default|pointer)$/);
            assert.ok(cursor.guideOnCanvas && cursor.guideImmediatelyHidden, JSON.stringify(cursor));
        }
        const drawn = slowSettings || pressureCase || timeoutCase ? undefined : await drawStrokes(page);
        const closing = page.waitForEvent('close', { timeout: 15000 });
        await page.keyboard.press('Escape');
        await closing;
        if (drawn) {
            const archived = await app.evaluate(() => globalThis.result.archivedObjects);
            assert.equal(archived, strokes);
            assert.equal(drawn.historyCopies, strokes);
            console.log('DRAWING_PERFORMANCE', JSON.stringify(drawn));
        }
        return { ...initial, ...result, cursor, drawn, slowSettings, pressureCase, timeoutDiagnostic };
    } finally {
        const launched = app.process();
        if (launched.exitCode === null && launched.signalCode === null) {
            const exited = once(launched, 'exit').then(() => true);
            await Promise.race([
                app.evaluate(({ app }) => { setTimeout(() => app.exit(), 0); }).catch(() => {}),
                delay(1000),
            ]);
            if (!(await Promise.race([exited, delay(4000, false)]))) {
                launched.kill();
                assert.ok(await Promise.race([exited, delay(4000, false)]), 'Isolated acceptance instance still running');
            }
        }
    }
}

(async () => {
    assert.equal(process.platform, 'win32');
    fs.mkdirSync(root, { recursive: true });
    const result = [];
    assert.ok(!(pressureCase && timeoutCase));
    for (const slowSettings of pressureCase || timeoutCase ? [false] : [false, true])
        result.push(await run(slowSettings));
    fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify({ passed: true, result }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
