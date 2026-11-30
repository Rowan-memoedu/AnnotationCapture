const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { isolateWindow, prepareProfile } = require('./acceptance-window.cjs');

const root = process.env.ANNOTATION_EVIDENCE || 'D:/Artifacts/AnnotationCapture/acceptance';
const profile = path.join(root, `calculator-${Date.now()}`);
const glyphs = {
    '0': ['5,0 1,1 0,5 1,9 5,10 9,9 10,5 9,1 5,0'],
    '2': ['0,2 2,0 7,0 10,2 8,5 0,10 10,10'],
    '3': ['0,0 8,0 10,2 7,5 4,5 8,5 10,7 8,10 1,10'],
    '4': ['7,0 0,7 10,7', '7,0 7,10'],
    '5': ['10,0 1,0 0,5 6,4 10,6 10,8 7,10 0,10'],
    '7': ['0,0 10,0 4,10'],
    '9': ['9,6 5,6 1,5 0,2 3,0 7,0 10,3 9,7 5,10 1,10'],
    't': ['6,1 4,8 5,10 8,10', '1,4 9,4'],
    's': ['9,4 6,2 2,3 1,5 7,6 9,7 8,9 4,10 1,9'],
    '+': ['0,6 10,6', '5,2 5,10'], '−': ['0,6 10,6'],
    '=': ['0,4 10,4', '0,8 10,8'], '.': ['4,9 5,10 6,9 4,9'],
    '/': ['10,0 0,10'], '(': ['7,0 4,2 2,5 4,8 7,10'], ')': ['2,0 5,2 7,5 5,8 2,10'],
};
const tests = [
    { name: 'substitute-and-calculate', mode: 'calculator', rows: ['t² + 3/(2 + 5t) − 0.79', 't = 0.24'], expected: '2051/10000' },
    { name: 'substitute-and-round', mode: 'calculatorDecimal', rows: ['t² + 3/(2 + 5t) − 0.79', 't = 0.24'], expected: '0.205' },
    { name: 'omit-domain-note', mode: 'calculatorCas', rows: ['(s² − 4)/(s − 2)'], expected: '2+s' },
    { name: 'reject-actual-division-by-zero', mode: 'calculatorCas', rows: ['(s² − 4)/(s − 2)', 's = 2'], expectedStatus: 'review' },
];
const report = [];
let app;

function archiveFiles(directory) {
    return fs.readdirSync(directory, { recursive: true }).map(file => path.join(directory, file));
}

async function waitForNewResult(state, previousCount) {
    const deadline = Date.now() + 20000;
    do {
        const { jobs } = await state();
        if (jobs.length > previousCount && !['unconfigured', 'recognizing', 'ready'].includes(jobs[0].status)) return jobs[0];
        await delay(30);
    } while (Date.now() < deadline);
    throw new Error('No completed recognition');
}

(async () => {
    const { ANNOTATION_TEST_INVITATION_CODE, ...appEnv } = process.env;
    const inviteCode = ANNOTATION_TEST_INVITATION_CODE || JSON.parse(fs.readFileSync(process.env.ANNOTATION_INVITE_FILE, 'utf8')).inviteCode;
    const targetMs = Number(process.env.ANNOTATION_RECOGNITION_TARGET_MS || 3000);
    assert.ok(Number.isFinite(targetMs) && targetMs > 0, 'Invalid recognition latency target');
    const verifyArchiveOverlap = process.env.ANNOTATION_VERIFY_ARCHIVE_OVERLAP === '1';
    const exe = process.env.ANNOTATION_EXE;
    const archive = path.join(profile, 'Archive');
    prepareProfile(profile, { whiteboard: { enabled: false } });
    app = await _electron.launch({
        executablePath: exe || path.resolve('node_modules/electron/dist/electron.exe'),
        args: [...(exe ? [] : ['.']), '--testMode', '--userData', profile, '--archiveRoot', archive],
        env: appEnv,
    });
    const panel = await app.firstWindow();
    await panel.locator('#ac-invite-code').waitFor();
    await isolateWindow(app, panel);
    const state = () => panel.evaluate(() => require('electron').ipcRenderer.invoke('annotation:state'));
    await panel.locator('#ac-invite-code').fill(inviteCode);
    await panel.locator('#ac-login').click();
    await panel.waitForFunction(() => document.querySelector('#ac-login-status').textContent.includes('识别服务可用'));
    const exit = panel.locator('#ac-exit-after-recognition');
    assert.equal(await exit.isChecked(), false);
    assert.equal((await state()).config.calculatorDecimalPlaces, 3);

    await app.evaluate(({ clipboard, ipcMain, nativeImage, screen }) => {
        let copied = '';
        clipboard.writeText = value => { copied = value; };
        clipboard.readText = () => copied;
        ipcMain.removeHandler('annotation:screenshots');
        ipcMain.handle('annotation:screenshots', () => screen.getAllDisplays().map(display => {
            const width = Math.round(display.size.width * display.scaleFactor);
            const height = Math.round(display.size.height * display.scaleFactor);
            const png = nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 255), { width, height }).toDataURL();
            return { id: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor, png };
        }));
    });
    if (verifyArchiveOverlap) {
        await app.evaluate(({ ipcMain }) => {
            let release;
            const gate = new Promise(resolve => { release = resolve; });
            const check = globalThis.formulaArchiveCheck = { release, began: false, prepared: false, completed: false };
            const archive = ipcMain._invokeHandlers.get('annotation:archive');
            const prepare = ipcMain._invokeHandlers.get('annotation:formulaPrepare');
            if (!archive || !prepare) throw new Error('Missing formula archive handlers');
            ipcMain.removeHandler('annotation:archive');
            ipcMain.handle('annotation:archive', async (...args) => {
                const first = !check.began;
                check.began = true;
                if (first) await gate;
                const result = await archive(...args);
                if (first) check.completed = true;
                return result;
            });
            ipcMain.removeHandler('annotation:formulaPrepare');
            ipcMain.handle('annotation:formulaPrepare', (...args) => {
                const id = prepare(...args);
                if (id && !check.completed) check.prepared = true;
                return id;
            });
        });
    }

    async function openCanvas() {
        const opened = app.waitForEvent('window');
        await panel.evaluate(() => require('electron').ipcRenderer.invoke('annotation:capture', 'full'));
        const canvas = await opened;
        await canvas.waitForFunction(() => document.body.dataset.acReady === 'true');
        await isolateWindow(app, canvas, true);
        return canvas;
    }

    let canvas = await openCanvas();
    for (const [index, test] of tests.entries()) {
        if (index === 2) {
            await exit.check();
            await panel.locator('#ac-save-settings').click();
            await panel.waitForFunction(async () => (await require('electron').ipcRenderer.invoke('annotation:state')).config.exitAfterRecognition);
        }
        if (canvas.isClosed()) canvas = await openCanvas();
        const photo = canvas.locator('#main_photo');
        const geometry = await photo.boundingBox();
        const left = geometry.x + 250 + (index === 1 ? 535 : 0);
        const top = geometry.y + (index === 2 ? 400 : 160);
        await canvas.locator('#draw_free').click();
        async function stroke(points) {
            await canvas.mouse.move(...points[0]);
            await canvas.mouse.down();
            for (const point of points.slice(1)) await canvas.mouse.move(...point, { steps: 4 });
            await canvas.mouse.up();
        }
        for (const [row, value] of test.rows.entries()) {
            let cursor = left;
            for (const char of value) {
                const sup = char === '²';
                for (const line of glyphs[sup ? '2' : char] || []) {
                    const points = line.split(' ').map(point => point.split(',').map(Number));
                    await stroke(points.map(([x, y]) => [cursor + x * (sup ? 1.0 : 1.7), top + 8 + 54 * row + y * (sup ? 1.65 : 2.7) - (sup ? 12 : 0)]));
                }
                cursor += char === ' ' ? 9 : sup ? 14 : 23;
            }
        }
        // Keep and add real freehand ink outside both recognized regions.
        await stroke([[left, top + 148], [left + 36, top + 150]]);
        await canvas.keyboard.press('Control+Shift+Enter');
        const selection = canvas.locator('#ac-selection');
        await selection.waitFor();
        await canvas.locator('#ac-output-format').selectOption(test.mode);
        const box = await selection.boundingBox();
        const x = value => box.x + (value - geometry.x) / geometry.width * box.width;
        const y = value => box.y + (value - geometry.y) / geometry.height * box.height;
        await canvas.mouse.move(x(left - 16), y(top - 10));
        await canvas.mouse.down();
        await canvas.mouse.move(x(left + 525), y(top + 125), { steps: 7 });
        const started = Date.now();
        await canvas.mouse.up();
        if (verifyArchiveOverlap && index === 0) {
            const deadline = Date.now() + 2500;
            let preparedBeforeArchive = false;
            do {
                preparedBeforeArchive = await app.evaluate(() => {
                    const check = globalThis.formulaArchiveCheck;
                    return check.began && check.prepared && !check.completed;
                });
                if (!preparedBeforeArchive) await delay(30);
            } while (!preparedBeforeArchive && Date.now() < deadline);
            assert.ok(preparedBeforeArchive, 'Recognition was still waiting for the archive');
            assert.equal((await state()).jobs.length, 0, 'Published a formula before the archive was saved');
            assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), '');
            await app.evaluate(() => globalThis.formulaArchiveCheck.release());
        }
        const job = await waitForNewResult(state, index);
        const elapsedMs = Date.now() - started;
        assert.equal(job.status, test.expectedStatus || 'copied', `${test.name}: ${job.message}; ${job.recognizedLatex}`);
        if (test.expected) {
            assert.equal(job.latex.replace(/\s/g, ''), test.expected);
            assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), job.latex);
        }
        const files = archiveFiles(archive);
        const log = files.find(file => file.endsWith(`formula-${job.id}.json`));
        assert.ok(log && files.includes(job.path), 'Missing crop or result archive');
        const saved = JSON.parse(fs.readFileSync(log, 'utf8'));
        assert.equal(saved.attempts.at(-1).recognizedLatex, job.recognizedLatex);
        assert.equal(saved.attempts.at(-1).output, job.latex);
        assert.equal(canvas.isClosed(), index >= 2);
        const { requestMs, upstreamMs } = saved.attempts.at(-1);
        report.push({ name: test.name, status: job.status, transcription: job.recognizedLatex, output: job.latex, elapsedMs, jobMs: job.durationMs, requestMs, upstreamMs, targetMs, captureKept: !canvas.isClosed(), ...(verifyArchiveOverlap && index === 0 ? { startedBeforeArchive: true } : {}) });
        console.log('CALCULATOR_RECOGNITION', JSON.stringify(report.at(-1)));
    }
    const slow = report.filter(test => test.elapsedMs >= targetMs);
    assert.equal(slow.length, 0, `${slow.map(test => `${test.name}: ${test.elapsedMs} ms`).join(', ')} exceeded the ${targetMs} ms target`);
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(async () => {
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(path.join(profile, 'calculator-report.json'), JSON.stringify({ passed: !process.exitCode, results: report }, null, 2));
    if (app) await app.evaluate(({ app }) => app.exit()).catch(() => {});
});
