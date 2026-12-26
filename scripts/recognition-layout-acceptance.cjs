// Exercise the actual desktop result renderer and local MathJax typesetter.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { isolateWindow, prepareProfile } = require('./acceptance-window.cjs');

const root = process.env.ANNOTATION_EVIDENCE;
assert.ok(root, 'Set ANNOTATION_EVIDENCE to an isolated test directory');
fs.mkdirSync(root, { recursive: true });
const profile = fs.mkdtempSync(path.join(root, 'layout-'));
prepareProfile(profile, { whiteboard: { enabled: false }, exitAfterRecognition: false });
const short = '\\frac{1}{2}';
const medium = Array.from({length: 12}, (_, i) => `\\frac{x^{${i + 1}}}{1+x}`).join('+');
const long = Array.from({length: 48}, (_, i) => `\\frac{x^{${i + 1}}}{\\sqrt{1+x^2}}`).join('+');
const tall = '\\begin{aligned}' + Array.from({length: 9}, (_, i) => `a_${i}&=\\frac{1}{1+x^{${i + 1}}}`).join('\\\\') + '\\end{aligned}';
const unrenderable = '\\require{unsupported} ' + '1234567890'.repeat(45);
const mixed = [short, medium, tall];
const longText = 'Synthetic OCR text with a long token: ' + 'abcdefghij'.repeat(75);
const academySource = [String.raw`\dfrac{x,y}{2}`, String.raw`\ln|t-8|+K`, String.raw`37\%`];
const academyExpected = [String.raw`\frac{x,y}{2}`, String.raw`\ln\left|t-8\right|+K`, String.raw`37\%`];
const results = [short, medium, long, tall, unrenderable, mixed, longText, academySource];
let app;
async function drag(page, from, to) {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
    await page.mouse.up();
}
async function checkPreview(preview, scrollable) {
    const bounds = await preview.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const parent = el.parentElement.getBoundingClientRect();
        const width = el.clientWidth, content = el.scrollWidth;
        el.scrollLeft = content;
        const end = el.scrollLeft;
        el.scrollLeft = 0;
        return {left: rect.left, right: rect.right, parentLeft: parent.left,
            parentRight: parent.right, width, content, end};
    });
    assert.ok(bounds.left >= bounds.parentLeft - 1 && bounds.right <= bounds.parentRight + 1, JSON.stringify(bounds));
    if (scrollable) {
        assert.ok(bounds.content > bounds.width + 10, JSON.stringify(bounds));
        assert.ok(bounds.end >= bounds.content - bounds.width - 2, JSON.stringify(bounds));
    }
}
(async () => {
    const executable = process.env.ANNOTATION_EXE;
    app = await _electron.launch({
        executablePath: executable || require('electron'),
        args: [...(executable ? [] : ['.']), '--testMode', '--userData', profile, '--archiveRoot', path.join(profile, 'Archive')],
    });
    const panel = await app.firstWindow();
    await panel.locator('#ac-invite-code').waitFor();
    await isolateWindow(app, panel);
    await app.evaluate(({ ipcMain, nativeImage, screen, session, clipboard }, formulas) => {
        let copied = '', index = 0;
        clipboard.readText = () => copied;
        clipboard.writeText = text => { copied = text; };
        ipcMain.removeHandler('annotation:screenshots');
        ipcMain.handle('annotation:screenshots', () => [screen.getPrimaryDisplay()].map(display => {
            const width = Math.round(display.size.width * display.scaleFactor);
            const height = Math.round(display.size.height * display.scaleFactor);
            return { id: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor,
                png: nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 255), {width, height}).toDataURL() };
        }));
        session.fromPartition('annotation-recognition').fetch = async (url) => {
            if (url.endsWith('/login')) return Response.json({token: 'fixture'.repeat(5), accountId: 'fixture', label: 'Fixture', providerReady: true});
            if (!url.endsWith('/recognize')) throw Error('Unexpected fixture URL');
            const formula = formulas[index++];
            return Response.json(Array.isArray(formula)
                ? {latex: formula.join('\n'), formulas: formula, model: 'fixture'}
                : {latex: formula, model: 'fixture'});
        };
        // Exercise the narrower copy column when a sibling Fill button is present.
        const handler = ipcMain._invokeHandlers.get('annotation:captureFormulaResult');
        ipcMain.removeHandler('annotation:captureFormulaResult');
        ipcMain.handle('annotation:captureFormulaResult', async (...args) => {
            const result = await handler(...args);
            return result && {...result, canFill: true};
        });
    }, results);
    const login = await panel.evaluate(() => require('electron').ipcRenderer.invoke('annotation:login', 'fixture'));
    assert.equal(login.providerReady, true);
    const opened = app.waitForEvent('window');
    await panel.evaluate(() => require('electron').ipcRenderer.invoke('annotation:capture', 'full'));
    const capture = await opened;
    await capture.waitForFunction(() => document.body.dataset.acReady === 'true');
    await isolateWindow(app, capture, true);
    const photo = await capture.locator('#main_photo').boundingBox();
    await drag(capture, [photo.x+photo.width*.25, photo.y+photo.height*.25], [photo.x+photo.width*.32, photo.y+photo.height*.32]);
    const rail = capture.locator('#ac-capture-results');
    const cards = rail.locator('.ac-capture-result');
    let initialWidth;
    for (const [index, formula] of results.entries()) {
        await capture.keyboard.press('Control+Shift+Enter');
        await capture.locator('#ac-output-format').selectOption(formula === longText ? 'text' : formula === academySource ? 'mathAcademy' : 'latex');
        const selection = await capture.locator('#ac-selection').boundingBox();
        await drag(capture, [selection.x+selection.width*.15, selection.y+selection.height*.15],
            [selection.x+selection.width*.45, selection.y+selection.height*.45]);
        await capture.locator('#ac-formula-dialog').waitFor({state: 'hidden'});
        const card = cards.nth(index);
        if (Array.isArray(formula)) {
            await card.locator('.ac-recognition-math').nth(formula.length - 1).waitFor({timeout: 45000});
            assert.equal(await card.locator('.ac-recognition-math').count(), formula.length);
        } else if (formula === unrenderable || formula === longText) {
            await card.getByText(formula, {exact: true}).waitFor({timeout: 45000});
        } else await card.locator('.ac-recognition-math').waitFor({timeout: 45000});
        await checkPreview(card.locator('.ac-recognition-preview'), index === 2);
        if (index === 0) initialWidth = (await rail.boundingBox()).width;
        if (index === 1) assert.ok((await rail.boundingBox()).width > initialWidth + 20, 'Result rail did not grow with formula');
    }
    // Zoom narrows the available CSS viewport without changing the screenshot.
    await capture.keyboard.press('Control+Shift+Enter');
    await capture.locator('#ac-selection').waitFor();
    for (const zoom of [1, 1.5, 2]) {
        await capture.evaluate(zoom => require('electron').webFrame.setZoomFactor(zoom), zoom);
        await capture.waitForFunction(() => {
            const rail = document.querySelector('#ac-capture-results');
            const selection = document.querySelector('#ac-selection');
            return rail.getBoundingClientRect().left >= selection.getBoundingClientRect().right;
        });
        await checkPreview(cards.nth(2).locator('.ac-recognition-preview'), true);
        const bounds = await rail.evaluate(el => ({right: el.getBoundingClientRect().right, viewport: innerWidth, width: el.clientWidth, scrollWidth: el.scrollWidth}));
        assert.ok(bounds.right <= bounds.viewport && bounds.scrollWidth <= bounds.width + 1, JSON.stringify(bounds));
        console.log(`Recognition rail bounded at zoom ${zoom}`);
    }
    await cards.nth(2).click();
    await capture.waitForFunction(() => document.querySelectorAll('.ac-capture-result')[2].dataset.copy === 'success');
    assert.equal(await app.evaluate(({clipboard}) => clipboard.readText()), long);
    await cards.nth(5).click();
    await capture.waitForFunction(() => document.querySelectorAll('.ac-capture-result')[5].dataset.copy === 'success');
    assert.equal(await app.evaluate(({clipboard}) => clipboard.readText()), mixed.join(', '));
    const academySlot = rail.locator(':scope > div').nth(7);
    const partButtons = academySlot.locator('.ac-copy-result-part');
    assert.equal(await partButtons.count(), academyExpected.length);
    for (const [index, value] of academyExpected.entries()) {
        await partButtons.nth(index).click();
        await capture.waitForFunction(i => document.querySelectorAll('.ac-copy-result-part')[i]?.dataset.copy === 'success', index);
        assert.equal(await app.evaluate(({clipboard}) => clipboard.readText()), value);
    }
    await cards.nth(7).click();
    await capture.waitForFunction(() => document.querySelectorAll('.ac-capture-result')[7].dataset.copy === 'success');
    assert.equal(await app.evaluate(({clipboard}) => clipboard.readText()), academyExpected.join(', '));
    const academyCard = panel.locator('.ac-card[data-job-id]').filter({has: panel.getByRole('img', {name: academyExpected[0], exact: true})});
    const academyId = await academyCard.getAttribute('data-job-id');
    await academyCard.locator(`#edit-result-${academyId}`).click();
    assert.equal(await academyCard.locator('textarea').count(), 3);
    await academyCard.locator('textarea').nth(1).fill('\\dfrac{5}{6}');
    await academyCard.locator(`#copy-part-${academyId}-2`).click();
    await panel.waitForFunction(() => document.querySelector('#ac-panel-status')?.textContent.includes('已复制到剪贴板'));
    assert.equal(await app.evaluate(({clipboard}) => clipboard.readText()), '\\frac{5}{6}');
    await academyCard.locator(`#copy-${academyId}`).click();
    const edited = [academyExpected[0], '\\frac{5}{6}', academyExpected[2]];
    await panel.waitForFunction(async ({id, expected}) => {
        const state = await require('electron').ipcRenderer.invoke('annotation:state');
        return JSON.stringify(state.jobs.find(job => job.id === id)?.displayParts.map(p => p.text)) === JSON.stringify(expected);
    }, {id: academyId, expected: edited});
    assert.equal(await app.evaluate(({clipboard}) => clipboard.readText()), edited.join(', '));
    console.log('Math Academy multi-formula copy and separate edit verified');
    const panelPreview = panel.locator('.ac-card[data-job-id] .ac-recognition-preview').filter({has: panel.getByRole('img', {name: long, exact: true})});
    await panelPreview.waitFor({timeout: 45000});
    await checkPreview(panelPreview, true);
    console.log('Recognition layout: dynamic rail, bounded horizontal scroll, tall formula, fallback and long text, multiple formulas, fill button, zoom, settings preview and original copy verified');
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(async () => {
    if (app) await app.evaluate(({app}) => app.exit()).catch(() => {});
});
