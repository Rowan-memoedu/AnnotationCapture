const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { isolateWindow, prepareProfile } = require('./acceptance-window.cjs');

const root = process.env.ANNOTATION_EVIDENCE || 'D:/Artifacts/AnnotationCapture/tool-controls';
const profile = path.join(root, `profile-${Date.now()}`);
prepareProfile(profile, {
    shortcut: 'Control+Alt+F19', fullShortcut: 'Alt+F20', ocrShortcut: 'Control+Alt+F21',
    whiteboard: { enabled: false }, whiteboardAutoOpenReset: true,
});
const config = page => page.evaluate(() => require('electron').ipcRenderer.invoke('annotation:captureConfig'));
const color = '#224466';
const line = [[300, 280], [325, 282], [349, 280], [380, 277], [406, 280]];
const triangle = [[520, 260], [575, 325], [475, 324], [520, 262]];
const square = [[300, 410], [368, 410], [368, 476], [300, 479], [302, 413]];
const circle = Array.from({ length: 15 }, (_, i) => [
    520 + 36 * Math.cos(i * Math.PI / 7), 438 + 35 * Math.sin(i * Math.PI / 7),
]);
let app;
(async () => {
    app = await _electron.launch({
        executablePath: process.env.ANNOTATION_EXE || path.resolve('node_modules/electron/dist/electron.exe'),
        args: [...(process.env.ANNOTATION_EXE ? [] : ['.']), '--userData', profile, '--testMode'],
        timeout: 30_000,
    });
    const panel = await app.firstWindow();
    await panel.waitForSelector('#ac-pen-color');
    await isolateWindow(app, panel);
    await app.evaluate(({ ipcMain, screen, nativeImage }) => {
        ipcMain.removeHandler('annotation:screenshots');
        ipcMain.handle('annotation:screenshots', () => screen.getAllDisplays().map(d => {
            const width = Math.round(d.size.width * d.scaleFactor);
            const height = Math.round(d.size.height * d.scaleFactor);
            return { id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor,
                png: nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 255), { width, height }).toDataURL() };
        }));
        const archive = ipcMain._invokeHandlers.get('annotation:archive');
        ipcMain.removeHandler('annotation:archive');
        ipcMain.handle('annotation:archive', (event, input) => {
            globalThis.lastToolControlScene = input.annotations.canvas.objects;
            return archive(event, input);
        });
    });
    async function open() {
        const next = app.waitForEvent('window');
        await panel.evaluate(() => require('electron').ipcRenderer.invoke('annotation:capture', 'full'));
        const page = await next;
        page.on('pageerror', error => console.error(error));
        await page.waitForFunction(() => document.body.dataset.acReady === 'true');
        await isolateWindow(app, page, true);
        return page;
    }
    async function finish(page) {
        const closed = page.waitForEvent('close');
        await page.keyboard.press('Escape');
        await closed;
        return app.evaluate(() => globalThis.lastToolControlScene);
    }
    async function stroke(page, points, { hold = false, pen = false } = {}) {
        if (!pen) {
            await page.mouse.move(...points[0]);
            await page.mouse.down();
            for (const p of points.slice(1)) await page.mouse.move(...p, { steps: 3 });
            if (hold) await page.waitForTimeout(630);
            await page.mouse.up();
            return;
        }
        const cdp = await page.context().newCDPSession(page);
        const draw = (type, [x, y], buttons) => cdp.send('Input.dispatchMouseEvent', {
            type, x, y, pointerType: 'pen', buttons,
            button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1,
            force: buttons ? 0.61 : 0,
        });
        await draw('mouseMoved', points[0], 0);
        await draw('mousePressed', points[0], 1);
        for (const p of points.slice(1)) await draw('mouseMoved', p, 1);
        if (hold) await page.waitForTimeout(630);
        await draw('mouseReleased', points.at(-1), 0);
        await cdp.detach();
    }
    assert.equal(await panel.locator('#ac-hold-shape-enabled').isChecked(), true);
    let page = await open();
    const enabled = p => p.locator('#ac-hold-shape-enabled-capture');
    assert.equal(await page.locator('#draw_color').count(), 0);
    assert.equal(await enabled(page).isChecked(), true);
    await page.locator('#ac-pen-color-capture').fill(color);
    await page.locator('#ac-pen-width-setting-capture').fill('6');
    assert.equal((await config(page)).penWidth, 2);
    await page.evaluate(() => document.activeElement.blur());
    await stroke(page, line);
    await stroke(page, line.map(([x, y]) => [x, y + 42]), { hold: true });
    await stroke(page, triangle, { hold: true, pen: true });
    await stroke(page, square, { hold: true });
    await stroke(page, circle, { hold: true });
    const inks = await finish(page);
    const segmentCounts = inks.map(ink => ink.acPenPoints?.length);
    assert.equal(inks.length, 5, JSON.stringify(segmentCounts));
    assert.ok(inks[0].path.some(([command]) => command === 'Q'), JSON.stringify(inks[0].path));
    for (const [i, points] of [[1, 2], [2, 4], [3, 5], [4, 65]]) {
        assert.equal(inks[i].acPenPoints.length, points);
        assert.equal(inks[i].stroke, color);
        assert.equal(inks[i].strokeWidth, 6);
    }
    page = await open();
    assert.equal(await page.locator('#ac-pen-width-setting-capture').inputValue(), '2');
    await enabled(page).uncheck();
    await stroke(page, line, { hold: true });
    assert.equal((await config(page)).holdShapeEnabled, true);
    await page.locator('#ac-save-defaults').click();
    await page.waitForFunction(() => require('electron').ipcRenderer.invoke('annotation:captureConfig').then(c => !c.holdShapeEnabled));
    assert.ok((await finish(page))[0].acPenPoints.length > 2);
    page = await open();
    assert.equal(await enabled(page).isChecked(), false);
    await finish(page);
    await panel.waitForFunction(() => !document.querySelector('#ac-hold-shape-enabled').checked);
    await panel.locator('#ac-hold-shape-enabled').check();
    await panel.locator('#ac-save-settings').click();
    await panel.waitForFunction(() => require('electron').ipcRenderer.invoke('annotation:captureConfig').then(c => c.holdShapeEnabled));
    page = await open();
    assert.equal(await enabled(page).isChecked(), true);
    await finish(page);
    page = await open();
    await page.locator('#ac-formula-pen').click();
    assert.equal(await enabled(page).isChecked(), true);
    await page.locator('#ac-pen-width-setting-capture').fill('5');
    await page.locator('#draw_free').click();
    assert.equal(await page.locator('#ac-pen-width-setting-capture').inputValue(), '5');
    assert.equal(await page.locator('#ac-save-defaults').isEnabled(), true);
    await page.locator('#ac-formula-pen').click();
    await stroke(page, triangle, { hold: true, pen: true });
    await stroke(page, line);
    const formulaInk = await finish(page);
    assert.equal(formulaInk.length, 2);
    assert.equal(formulaInk[0].acHeldShape, true);
    assert.equal(formulaInk[0].acInk, undefined);
    assert.equal(formulaInk[0].acPenPoints.length, 4);
    assert.equal(formulaInk[0].strokeWidth, 5);
    assert.equal(typeof formulaInk[1].acInk, 'string');
    fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify({
        passed: true,
        checks: ['mouse and pen shapes', 'quick release', 'capture-local pen style', 'hold defaults saved from both surfaces', 'formula and ordinary pen share settings and snapped geometry stays out of formula recognition'],
    }, null, 2));
    console.log('TOOL_CONTROLS_ACCEPTANCE_PASSED');
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(async () => {
    if (app) await app.evaluate(({ app }) => app.exit()).catch(() => {});
});
