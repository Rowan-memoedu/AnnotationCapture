const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { isolateWindow, prepareProfile } = require('./acceptance-window.cjs');

const root = process.env.ANNOTATION_EVIDENCE || 'D:/Artifacts/AnnotationCapture/recognition-exit';
fs.mkdirSync(root, { recursive: true });
const profile = fs.mkdtempSync(path.join(root, 'profile-'));
const archive = path.join(profile, 'Archive');
prepareProfile(profile, { whiteboard: { enabled: false } });

let app;
async function launch() {
    const executable = process.env.ANNOTATION_EXE;
    app = await _electron.launch({
        executablePath: executable || path.resolve('node_modules/electron/dist/electron.exe'),
        args: [...(executable ? [] : ['.']), '--testMode', '--userData', profile, '--archiveRoot', archive],
    });
    const panel = await app.firstWindow();
    await panel.waitForFunction(() => document.querySelector('#ac-lasso-rule')?.value === 'intersect');
    await isolateWindow(app, panel);
    await app.evaluate(({ ipcMain, nativeImage, screen }) => {
        ipcMain.removeHandler('annotation:screenshots');
        ipcMain.handle('annotation:screenshots', () => [screen.getPrimaryDisplay()].map(display => {
            const width = Math.round(display.size.width * display.scaleFactor);
            const height = Math.round(display.size.height * display.scaleFactor);
            const bitmap = Buffer.alloc(width * height * 4, 255);
            const png = nativeImage.createFromBitmap(bitmap, { width, height }).toDataURL();
            return { id: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor, png };
        }));
    });
    return panel;
}

async function stop() {
    if (!app) return;
    const closed = app.waitForEvent('close');
    await app.evaluate(({ app }) => app.exit()).catch(() => {});
    await closed;
    app = undefined;
}

async function openCapture(panel) {
    const opened = app.waitForEvent('window');
    await panel.evaluate(() => require('electron').ipcRenderer.invoke('annotation:capture', 'full'));
    const capture = await opened;
    await capture.waitForFunction(() => document.body.dataset.acReady === 'true');
    await isolateWindow(app, capture, true);
    return capture;
}

async function drag(page, from, to) {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
    await page.mouse.up();
}

async function drawSample(capture) {
    const photo = await capture.locator('#main_photo').boundingBox();
    await drag(capture, [photo.x + photo.width * 0.25, photo.y + photo.height * 0.25],
        [photo.x + photo.width * 0.32, photo.y + photo.height * 0.32]);
}

async function openSelection(capture) {
    await capture.keyboard.press('Control+Shift+Enter');
    const checkbox = capture.getByRole('dialog').getByRole('checkbox', { name: '识别后自动退出' });
    await checkbox.waitFor();
    assert.equal(await capture.locator('#ac-cancel-selection').count(), 0);
    return checkbox;
}

async function recognize(capture, exits) {
    const selection = await capture.locator('#ac-selection').boundingBox();
    const closed = exits && capture.waitForEvent('close');
    await drag(capture,
        [selection.x + selection.width * 0.15, selection.y + selection.height * 0.15],
        [selection.x + selection.width * 0.45, selection.y + selection.height * 0.45]);
    if (closed) await closed;
    else {
        await capture.locator('#ac-formula-dialog').waitFor({ state: 'hidden' });
        assert.equal(capture.isClosed(), false);
    }
}

async function expectPanelSetting(panel, checked) {
    await panel.waitForFunction(value =>
        document.querySelector('#ac-exit-after-recognition')?.checked === value, checked);
}

async function savePanelSetting(panel, checked) {
    await panel.locator('#ac-exit-after-recognition').setChecked(checked);
    await panel.locator('#ac-save-settings').click();
    await panel.waitForFunction(async value =>
        (await require('electron').ipcRenderer.invoke('annotation:state')).config.exitAfterRecognition === value,
    checked);
}

(async () => {
    let panel = await launch();
    await expectPanelSetting(panel, false);
    let capture = await openCapture(panel);
    await drawSample(capture);
    let checkbox = await openSelection(capture);
    assert.equal(await checkbox.isChecked(), false);
    let format = capture.locator('#ac-output-format');
    const saveFormat = capture.getByRole('button', { name: '保存为默认' });
    await saveFormat.waitFor();
    const formatBounds = await format.boundingBox();
    const buttonBounds = await saveFormat.boundingBox();
    assert.ok(buttonBounds.x >= formatBounds.x + formatBounds.width);
    assert.ok(buttonBounds.y < formatBounds.y + formatBounds.height);
    assert.equal(await format.inputValue(), 'latex');
    assert.equal(await saveFormat.isDisabled(), true);
    await format.selectOption('text');
    assert.equal(await saveFormat.isEnabled(), true);
    assert.equal(await panel.locator('#ac-default-output-format').inputValue(), 'latex');
    await saveFormat.click();
    await capture.waitForFunction(() => document.querySelector('#ac-output-format-status').textContent === '默认设置已保存');
    assert.equal(await saveFormat.isDisabled(), true);
    await panel.waitForFunction(() => document.querySelector('#ac-default-output-format').value === 'text');
    await panel.locator('#ac-pressure-sensitivity').fill('70');
    await checkbox.press('Space');
    await expectPanelSetting(panel, true);
    assert.equal(await panel.locator('#ac-pressure-sensitivity').inputValue(), '70');
    await capture.screenshot({ path: path.join(profile, 'recognition-auto-exit.png') });
    await recognize(capture, true);
    assert.equal(fs.readdirSync(archive, { recursive: true }).filter(name => path.basename(name) === 'capture.png').length, 1);
    console.log('RECOGNITION_EXIT_CHECKED: settings synchronized; archived and closed');

    await stop();
    panel = await launch();
    await expectPanelSetting(panel, true);
    capture = await openCapture(panel);
    await drawSample(capture);
    checkbox = await openSelection(capture);
    assert.equal(await checkbox.isChecked(), true);
    format = capture.locator('#ac-output-format');
    assert.equal(await format.inputValue(), 'text');
    await format.selectOption('latex');
    await checkbox.uncheck();
    await expectPanelSetting(panel, false);
    await recognize(capture, false);
    checkbox = await openSelection(capture);
    assert.equal(await checkbox.isChecked(), false);
    assert.equal(await format.inputValue(), 'text');
    await savePanelSetting(panel, true);
    await capture.waitForFunction(() => document.querySelector('#ac-selection-exit-after-recognition').checked);
    await savePanelSetting(panel, false);
    await capture.waitForFunction(() => !document.querySelector('#ac-selection-exit-after-recognition').checked);
    const closed = capture.waitForEvent('close');
    await capture.keyboard.down('Escape');
    await closed;
    await stop();
    panel = await launch();
    await expectPanelSetting(panel, false);
    capture = await openCapture(panel);
    assert.equal(await (await openSelection(capture)).isChecked(), false);
    assert.equal(await capture.locator('#ac-output-format').inputValue(), 'text');
    console.log('RECOGNITION_OUTPUT_DEFAULT: settings synchronized; default survived reopen and restart');
    console.log('RECOGNITION_EXIT_UNCHECKED: canvas retained; settings updates and restart synchronized');

    await Promise.all([capture.waitForEvent('close'), capture.keyboard.down('Escape')]);
    await app.evaluate(({ clipboard, session }) => {
        let text = '';
        let calls = 0;
        let resolveFirst;
        const first = new Promise(resolve => { resolveFirst = resolve; });
        globalThis.releaseFirstRecognition = resolveFirst;
        clipboard.readText = async () => text;
        clipboard.writeText = async value => { text = value; };
        session.fromPartition('annotation-recognition').fetch = async url => {
            if (url.endsWith('/login')) return Response.json({
                token: 'fixture'.repeat(5), accountId: 'fixture', label: 'Fixture', providerReady: true,
            });
            if (!url.endsWith('/recognize')) throw new Error('Unexpected recognition fixture URL');
            const index = ++calls;
            if (index === 1) await first;
            const latex = ['\\frac{1}{2}', '\\sqrt{3}', 'sqrt(2*8)', 'sqrt(3)*x'][index - 1];
            return Response.json({ latex, model: 'fixture' });
        };
    });
    const login = await panel.evaluate(() => require('electron').ipcRenderer.invoke('annotation:login', 'fixture'));
    assert.equal(login.providerReady, true);
    capture = await openCapture(panel);
    await drawSample(capture);
    const rail = capture.locator('#ac-capture-results');
    const results = rail.getByRole('button');
    const readClipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());
    for (let index = 0; index < 2; index++) {
        await openSelection(capture);
        await capture.locator('#ac-output-format').selectOption('latex');
        if (index === 1) await app.evaluate(({ clipboard }) => clipboard.writeText('external copy'));
        await recognize(capture, false);
    }
    const rendered = rail.locator('.ac-recognition-math');
    const move = capture.locator('#draw_select_draw');
    await rendered.first().waitFor();
    assert.deepEqual(await results.allTextContents(), ['']);
    assert.equal(await readClipboard(), '\\sqrt{3}');
    await capture.locator('#draw_select').hover();
    await move.click();
    assert.equal(await capture.locator('#ac-completion').getAttribute('data-tool'), 'move');
    await rail.waitFor({ state: 'visible' });
    await app.evaluate(({ clipboard }) => clipboard.writeText('another external copy'));
    await app.evaluate(() => globalThis.releaseFirstRecognition());
    await rendered.nth(1).waitFor();
    assert.deepEqual(await results.allTextContents(), ['', '']);
    assert.equal(await readClipboard(), '\\frac{1}{2}');
    const railBounds = await rail.boundingBox();
    assert.ok(railBounds.x > (await capture.locator('body').boundingBox()).width / 2);
    await results.nth(1).click();
    await capture.waitForFunction(() => document.querySelectorAll('.ac-capture-result')[1]?.dataset.copy === 'success');
    assert.equal(await readClipboard(), '\\sqrt{3}');
    assert.ok(await rendered.first().evaluate(node => getComputedStyle(node).maskImage.includes('data:image/svg+xml')));
    await panel.locator('.ac-card[data-job-id] .ac-recognition-math').first().waitFor();
    assert.equal(await panel.locator('.ac-card[data-job-id] textarea').first().isVisible(), false);
    for (const expected of ['4', '']) {
        await openSelection(capture);
        await capture.locator('#ac-output-format').selectOption('calculatorDecimal');
        await recognize(capture, false);
        const card = results.nth(expected ? 2 : 3);
        if (expected) await card.getByText(expected, { exact: true }).waitFor();
        else await card.locator('.ac-recognition-math').waitFor();
    }
    await capture.screenshot({ path: path.join(profile, 'recognition-results.png') });
    const checkedTools = [];
    async function checkTool(tool, trigger) {
        if (trigger) await capture.locator(trigger).hover();
        await capture.locator(tool).click();
        await rail.waitFor({ state: 'visible' });
        assert.equal(await results.count(), 4);
        checkedTools.push(tool);
    }
    for (const tool of ['rect', 'free', 'draw', 'lasso'])
        await checkTool(`#draw_select_${tool}`, '#draw_select');
    for (const tool of ['pencil', 'eraser', 'spray'])
        await checkTool(`#draw_free_${tool}`, '#draw_free');
    for (const tool of ['rect', 'ellipse', 'diamond', 'circle', 'line', 'arrow', 'polyline', 'polygon', 'text', 'number', 'mask'])
        await checkTool(`#draw_shapes_${tool}`, '#draw_shapes');
    for (const tool of ['pixelate', 'blur', 'brightness', 'contrast', 'saturation', 'hue', 'gamma', 'noise',
        'invert', 'sepia', 'bw', 'brownie', 'vintage', 'koda', 'techni', 'polaroid'])
        await checkTool(`#draw_filters_${tool}`, '#draw_filters');
    await checkTool('#ac-formula-pen');
    await checkTool('#draw_whiteboard_center', '#ac-whiteboard');
    await checkTool('#draw_whiteboard_rect', '#ac-whiteboard');
    await checkTool('#draw_whiteboard_free', '#ac-whiteboard');
    await checkTool('#draw_submit_settings', '#tool_web_answer_submit');
    await checkTool('#draw_free');
    await openSelection(capture);
    assert.equal(await capture.locator('#ac-formula-dialog #ac-capture-results').count(), 1);
    await rail.waitFor({ state: 'visible' });
    assert.deepEqual(await results.allTextContents(), ['', '', '4', '']);
    console.log(`RECOGNITION_RESULTS: ${checkedTools.length} tool switches preserved the rendered results and numeric output; original copy values verified`);
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(stop);
