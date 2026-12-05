const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { isolateWindow, prepareProfile } = require('./acceptance-window.cjs');

const root = process.env.ANNOTATION_EVIDENCE || path.resolve('D:/Artifacts/AnnotationCapture/derivation');
const profile = path.join(root, `profile-${Date.now()}`);
const archive = path.join(profile, 'Archive');
const live = !!process.env.ANNOTATION_INVITE_FILE;
const glyphs = {
    '2': ['0,2 2,0 7,0 10,2 8,5 0,10 10,10'],
    '4': ['7,0 0,7 10,7', '7,0 7,10'],
    '0': ['5,0 2,1 0,5 1,9 5,10 9,8 10,4 8,1 5,0'],
    '5': ['9,0 1,0 0,5 5,4 8,5 9,7 7,10 1,10'],
    '7': ['0,0 10,0 4,10'],
    x: ['1,2 8,10', '8,2 1,10'],
    v: ['0,2 4,10 9,2'],
    '.': ['4,9 4.5,9.5'],
    '+': ['0,6 9,6', '4.5,2 4.5,10'],
    '=': ['0,4 9,4', '0,8 9,8'],
};

async function stroke(page, points) {
    await page.mouse.move(...points[0]);
    await page.mouse.down();
    for (const point of points.slice(1)) await page.mouse.move(...point, { steps: 3 });
    await page.mouse.up();
}
async function write(page, content, left, top) {
    for (const char of content) {
        for (const line of glyphs[char]) {
            const points = line.split(' ').map(p => p.split(',').map(Number));
            await stroke(page, points.map(([x, y]) => [left + x * 2, top + y * 2.8]));
        }
        left += 31;
    }
}
const bitmap = page => page.locator('#draw_photo').evaluate(canvas => canvas.toDataURL());
const painted = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const result = { live, checks: [] };
let app, currentPage;
async function main() {
    prepareProfile(profile, { whiteboard: { enabled: false } });
    const exe = process.env.ANNOTATION_EXE;
    app = await _electron.launch({
        executablePath: exe || path.resolve('node_modules/electron/dist/electron.exe'),
        args: [...(exe ? [] : ['.']), '--testMode', '--userData', profile, '--archiveRoot', archive],
    });
    const panel = await app.firstWindow();
    await panel.locator('#ac-save-settings').waitFor();
    await isolateWindow(app, panel);
    if (live) {
        const { inviteCode } = JSON.parse(fs.readFileSync(process.env.ANNOTATION_INVITE_FILE, 'utf8'));
        const ready = await panel.evaluate(async code => {
            const ipc = require('electron').ipcRenderer;
            const login = await ipc.invoke('annotation:login', code);
            return login.loggedIn && login.providerReady;
        }, inviteCode);
        assert.equal(ready, true, 'The live recognition service must be ready');
    }
    await app.evaluate(({ ipcMain, screen, nativeImage }, live) => {
        ipcMain.removeHandler('annotation:screenshots');
        ipcMain.handle('annotation:screenshots', () => screen.getAllDisplays().map(d => {
            const width = Math.round(d.size.width * d.scaleFactor), height = Math.round(d.size.height * d.scaleFactor);
            const png = nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 255), { width, height }).toDataURL();
            return { id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor, png };
        }));
        if (live) {
            globalThis.derivationReads = [];
            const read = ipcMain._invokeHandlers.get('annotation:inkRecognize');
            ipcMain.removeHandler('annotation:inkRecognize');
            ipcMain.handle('annotation:inkRecognize', async (...args) => {
                const start = Date.now();
                const answer = await read(...args);
                globalThis.derivationReads.push({ previous: answer.latex, prefix: answer.prefixLatex, ms: Date.now() - start });
                return answer;
            });
            return;
        }
        globalThis.derivationReads = [];
        ipcMain.removeHandler('annotation:inkRecognize');
        ipcMain.handle('annotation:inkRecognize', async (_e, _id, png, mode) => {
            const { width, height } = nativeImage.createFromDataURL(png).getSize();
            if (mode !== 'completion') throw Error('Expected automatic formula completion');
            globalThis.derivationReads.push({ width, height });
            await new Promise(resolve => setTimeout(resolve, 500));
            if (globalThis.completionFixture === 'single')
                return { latex: '', prefixLatex: '2+4=', suffixLatex: '9', calculation: '2+4', model: 'fixture' };
            if (globalThis.completionFixture === 'third')
                return { latex: '(x+1)^2', prefixLatex: 'x^2+2x+', suffixLatex: '1', model: 'fixture' };
            return { latex: '2x+4=7', prefixLatex: 'x+', model: 'fixture' };
        });
    }, live);
    const cases = [
        ['12\\dot{u}+\\frac{v}{0.25}=8', '\\dot u+', '\\frac{1}{3}v=\\frac{2}{3}'],
        ['-4t+2=-3','t-', '\\frac{1}{2}=\\frac{3}{4}'],
        ['\\frac{3}{4}z=6','z=', '8'],
        ['2x+40=6','x+2',null], ['2x+4=7','x+2=\\frac{7}{2}',null],
        ['2x+4=7','y+',null], ['2x+4=7','x',null], ['2x+4=7','x-',null],
        ['0t+2=3','t+',null], ['2t+\\frac{1}{0}=3','t+',null],
        ['ax+a=2','x+',null], ['2x+2\\frac{1}{4}=3','x+',null],
    ];
    for (const [previous, prefix, expected] of cases) {
        const actual = await panel.evaluate(([a, b]) => require('electron').ipcRenderer.invoke('annotation:derivationSuffix', a, b), [previous, prefix]);
        assert.equal(actual, expected, `${previous} / ${prefix}`);
    }
    result.checks.push('real bundled calculator, exact fractions, ambiguous and unsupported prefixes, zero divisor');
    async function open({ dotted = false, firstLine = false } = {}) {
        if (!live) await app.evaluate((_electron, fixture) => { globalThis.completionFixture = fixture; }, firstLine ? 'single' : 'pair');
        const opened = app.waitForEvent('window');
        await panel.evaluate(() => require('electron').ipcRenderer.invoke('annotation:capture', 'full'));
        const page = await opened;
        currentPage = page;
        await page.waitForFunction(() => document.body.dataset.acReady === 'true');
        await isolateWindow(app, page, true);
        const bounds = await page.locator('.upper-canvas').boundingBox();
        const x = bounds.x + Math.min(340, bounds.width * 0.28);
        const y = bounds.y + Math.min(220, bounds.height * 0.28);
        await page.locator('#draw_free').click();
        if (dotted) {
            await write(page, '4v+', x, y);
            await stroke(page, [[x + 40, y - 5], [x + 41, y - 4]]);
            await write(page, 'v', x + 126, y - 23);
            await stroke(page, [[x + 92, y + 12], [x + 180, y + 12]]);
            await write(page, '0.5', x + 94, y + 22);
            await write(page, '=7', x + 196, y);
        } else if (!firstLine) await write(page, '2x+4=7', x, y);
        await page.locator('#ac-formula-pen').click();
        const toggle = page.locator('#ac-derivation-toggle');
        assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
        const nextY = y + (firstLine ? 0 : dotted ? 104 : 70);
        await write(page, firstLine ? '2+4=' : dotted ? 'v+' : 'x+', x, nextY);
        if (dotted) await stroke(page, [[x + 9, nextY - 5], [x + 10, nextY - 4]]);
        return { page, x, y: nextY, ghost: page.locator('#ac-derivation-preview') };
    }
    async function finish(page) {
        const before = fs.existsSync(archive) ? fs.readdirSync(archive, { recursive: true }) : [];
        await page.keyboard.press('Escape');
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
            const files = fs.existsSync(archive) ? fs.readdirSync(archive, { recursive: true }) : [];
            const fresh = files.find(f => path.basename(f) === 'annotations.json' && !f.includes('.pending-') && !before.includes(f));
            if (fresh) return JSON.parse(fs.readFileSync(path.join(archive, fresh), 'utf8')).canvas.objects;
            await delay(100);
        }
        throw Error('No saved canvas');
    }
    const first = await open();
    const { page, ghost } = first;
    const start = Date.now();
    await painted(page);
    const ink = await bitmap(page);
    await ghost.waitFor({ timeout: 60000 });
    result.pauseToPreviewMs = Date.now() - start;
    assert.match(await ghost.getAttribute('aria-label'), /2=\\frac\{7\}\{2\}$/);
    assert.ok(await bitmap(page) === ink, 'Preview must remain outside canvas/history/export');
    const b = await ghost.boundingBox();
    assert.ok(b.x > first.x + 47 && b.x < first.x + 76, JSON.stringify({ box: b, x: first.x, y: first.y }));
    assert.ok(b.y < first.y + 25 && b.y + b.height > first.y + 14);
    await page.screenshot({ path: path.join(root, live ? 'live-preview.png' : 'preview.png'),
        clip: { x: Math.floor(first.x - 16), y: Math.floor(first.y - 90), width: 330, height: 165 } });
    const cdp = await page.context().newCDPSession(page);
    const point = { x: b.x + b.width / 2, y: b.y + b.height / 2, pointerType: 'pen', button: 'left' };
    await cdp.send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', buttons: 1, force: 0.6, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', buttons: 0, force: 0, clickCount: 1 });
    await ghost.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('#ac-ink-status').textContent.includes('已补全'));
    await page.waitForFunction(ink => document.querySelector('#draw_photo').toDataURL() !== ink, ink);
    const accepted = await bitmap(page);
    await page.keyboard.press('Control+z');
    await page.waitForFunction(ink => document.querySelector('#draw_photo').toDataURL() === ink, ink);
    await page.keyboard.press('Control+y');
    await page.waitForFunction(accepted => document.querySelector('#draw_photo').toDataURL() === accepted, accepted);
    const objects = await finish(page);
    assert.deepEqual(objects.filter(o => o.acFormula).map(o => o.acFormula.latex), ['2=\\frac{7}{2}']);
    assert.equal(objects.filter(o => o.acInk).length, 4);
    result.checks.push('two rows of freehand ink, suffix-only preview, physical pen tap, original pixels after undo, redo and archive');
    const single = await open({ firstLine: true });
    await single.ghost.waitFor({ timeout: 60000 });
    assert.match(await single.ghost.getAttribute('aria-label'), / 6$/);
    assert.ok((await single.ghost.boundingBox()).x > single.x + 110);
    await finish(single.page);
    result.checks.push('single-line pause with trailing equals places the exact calculation after the equals sign');
    if (live) {
        const dotted = await open({ dotted: true });
        const beginning = Date.now();
        await dotted.ghost.waitFor({ timeout: 60000 });
        result.dottedPauseToPreviewMs = Date.now() - beginning;
        assert.match(await dotted.ghost.getAttribute('aria-label'), /\\frac\{1\}\{2\}[vV]=\\frac\{7\}\{4\}$/);
        const pair = await app.evaluate(() => globalThis.derivationReads.at(-1));
        assert.match(pair.previous, /\\dot\s*(?:\{[vV]\}|[vV])/);
        assert.match(pair.prefix, /\\dot\s*(?:\{[vV]\}|[vV])\s*\+/);
        await dotted.page.screenshot({ path: path.join(root, 'dotted-preview.png'), clip: {
            x: Math.floor(dotted.x - 14), y: Math.floor(dotted.y - 144), width: 320, height: 220,
        } });
        const unaccepted = await finish(dotted.page);
        assert.equal(unaccepted.filter(o => o.acFormula).length, 0);
        result.checks.push('live dotted variable, stacked decimal denominator and unaccepted preview on exit');
    } else {
        const later = await open();
        await later.ghost.waitFor();
        await app.evaluate(() => { globalThis.completionFixture = 'third'; });
        await write(later.page, 'x+', later.x, later.y + 70);
        await later.page.waitForFunction(() => document.querySelector('#ac-derivation-preview').getAttribute('aria-label')?.endsWith(' 1'));
        assert.ok(await later.ghost.isVisible());
        assert.equal((await finish(later.page)).filter(o => o.acFormula).length, 0);
        const crops = await app.evaluate(() => globalThis.derivationReads);
        assert.ok(crops[0].height > crops[1].height && crops.at(-1).height > crops[0].height, JSON.stringify(crops));
        result.checks.push('third line triggers a fresh suggestion using preceding rows');
        const second = await open();
        await second.ghost.waitFor();
        const box = await second.ghost.boundingBox();
        await stroke(second.page, [[box.x + 5, box.y + 9], [box.x + 27, box.y + 29]]);
        await second.ghost.waitFor({ state: 'hidden' });
        const reads = await app.evaluate(() => globalThis.derivationReads.length);
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline && await app.evaluate(() => globalThis.derivationReads.length) === reads) await delay(30);
        assert.ok(await app.evaluate(() => globalThis.derivationReads.length) > reads);
        await second.page.locator('#ac-derivation-toggle').click();
        await delay(750);
        assert.equal(await second.ghost.isVisible(), false);
        const saved = await finish(second.page);
        assert.equal(saved.filter(o => o.acFormula).length, 0);
        assert.equal(saved.filter(o => o.acInk).length, 5);
        result.checks.push('writing through a visible suggestion, cancelling late OCR, dismissed previews excluded from the archive');
    }
}
main().then(() => { result.passed = true; }).catch(async error => {
    result.error = String(error);
    if (currentPage && !currentPage.isClosed()) result.status = await currentPage.locator('#ac-ink-status').textContent().catch(() => '');
    process.exitCode = 1;
}).finally(async () => {
    if (app) {
        if (live) result.syntheticTranscriptions = await app.evaluate(() => globalThis.derivationReads).catch(() => []);
        await app.close();
    }
    fs.writeFileSync(path.join(root, live ? 'live.json' : 'interaction.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
});
