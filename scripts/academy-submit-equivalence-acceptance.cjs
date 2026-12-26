const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { prepareProfile, isolateWindow } = require('./acceptance-window.cjs');

const values = ['159', '8', '151'];
const fields = values.map((_, i) => ({ id: `s${i + 1}`, format: 'latex', current: '' }));
const expected = fields.map(({ id }, i) => ({ id, value: values[i] }));
const evidence = process.env.ANNOTATION_EVIDENCE || os.tmpdir();
fs.mkdirSync(evidence, { recursive: true });
const profile = fs.mkdtempSync(path.join(evidence, 'academy-equivalence-'));
prepareProfile(profile, { archiveRoot: path.join(profile, 'archives'), exitAfterRecognition: false, outputFormat: 'latex', whiteboardAutoOpen: false });
const requests = [];
const fills = [];
let guideBoxes = [];
let app, peer;
const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/login') return res.end(JSON.stringify({ token: 'T'.repeat(43), accountId: 'fixture', label: 'fixture', providerReady: true }));
    if (req.url === '/session') return res.end(JSON.stringify({ label: 'fixture', providerReady: true }));
    if (req.url === '/answer-fields') {
        requests.push({ route: req.url, input: JSON.parse(body) });
        return res.end(JSON.stringify({ status: 'clarify', message: 'fixture: contextual mapping rejected' }));
    }
    if (req.url === '/recognize') {
        requests.push({ route: req.url, input: JSON.parse(body) });
        return res.end(JSON.stringify({ latex: values.join(', '), formulas: values, model: 'fixture' }));
    }
    res.writeHead(404); res.end('{}');
});

async function attachBrowser() {
    let endpoint;
    for (let attempt = 0; attempt < 50 && !endpoint; attempt++) {
        endpoint = await app.evaluate(() => process._getActiveHandles().map(handle => {
            try { return handle.address?.(); } catch { return null; }
        }).find(address => typeof address === 'string' && /ac-ma-|AnnotationCapture\.MathAcademy/.test(address)));
        if (!endpoint) await delay(100);
    }
    assert.ok(endpoint, 'Native browser endpoint not started');
    peer = net.createConnection(endpoint);
    await new Promise((resolve, reject) => { peer.once('connect', resolve); peer.once('error', reject); });
    let buffer = Buffer.alloc(0);
    peer.on('data', chunk => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
            const end = 4 + buffer.readUInt32LE(0);
            const message = JSON.parse(buffer.subarray(4, end));
            buffer = buffer.subarray(end);
            let result;
            const binding = { token: 'fixture', siteId: 'math-academy', studying: true, partial: true };
            if (message.action === 'bind') result = { ...binding, deferred: true };
            else if (message.action === 'question') result = { ...binding,
                context: { question: 'Fill [[s1]], [[s2]], [[s3]]', fields }, fieldBoxSpace: 'screen', fieldBoxes: guideBoxes };
            else if (message.action === 'fill') {
                assert.equal(message.token, binding.token);
                assert.deepEqual(message.answers, expected);
                assert.equal(message.detailed, true);
                fills.push(message.answers);
                result = { filled: expected.length, readback: expected, timings: { prepareMs: 2, writeMs: 2, confirmMs: 2 } };
            } else throw Error(`Unexpected browser request ${message.action}`);
            const body = Buffer.from(JSON.stringify({ id: message.id, result }));
            const header = Buffer.alloc(4); header.writeUInt32LE(body.length);
            peer.write(Buffer.concat([header, body]));
        }
    });
}

async function drag(page, from, to) {
    await page.mouse.move(...from); await page.mouse.down();
    await page.mouse.move(...to, { steps: 10 }); await page.mouse.up();
}
async function selectAll(page) {
    const box = await page.locator('#ac-selection').boundingBox();
    await drag(page, [box.x + 1, box.y + 1], [box.x + box.width - 1, box.y + box.height - 1]);
}

async function main() {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const executable = process.env.ANNOTATION_EXE;
    app = await _electron.launch({ executablePath: executable || require('electron'),
        args: [...(executable ? [] : ['.']), '--testMode', '--academyTest', '--userData', profile],
        env: { ...process.env, ANNOTATION_SERVICE_URL: `http://127.0.0.1:${server.address().port}` } });
    const panel = await app.firstWindow();
    await panel.locator('#ac-invite-code').waitFor();
    await isolateWindow(app, panel);
    await panel.locator('#ac-invite-code').fill('AC-controlled-fixture');
    await panel.locator('#ac-login').click();
    await panel.waitForFunction(() => document.querySelector('#ac-login-status').textContent.includes('识别服务可用'));
    await app.evaluate(({ ipcMain, nativeImage, screen, clipboard }) => {
        let text = 'fixture clipboard';
        clipboard.writeText = value => { text = value; };
        clipboard.readText = () => text;
        ipcMain.removeHandler('annotation:screenshots');
        ipcMain.handle('annotation:screenshots', () => screen.getAllDisplays().map(display => {
            const width = Math.round(display.size.width * display.scaleFactor), height = Math.round(display.size.height * display.scaleFactor);
            return { id: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor,
                png: nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 255), { width, height }).toDataURL() };
        }));
    });
    await attachBrowser();
    const display = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().bounds);
    let manualInk;
    for (const variant of ['manual', 'direct', 'region', 'direct-guides', 'region-guides']) {
        const firstRequest = requests.length;
        guideBoxes = [];
        const opened = app.waitForEvent('window');
        await panel.evaluate(() => require('electron').ipcRenderer.invoke('annotation:capture', 'full'));
        const canvas = await opened;
        await canvas.waitForFunction(() => document.body.dataset.acReady === 'true');
        await isolateWindow(app, canvas, true);
        await canvas.waitForFunction(() => document.querySelector('#draw_free_pencil')?.classList.contains('select'));
        const geometry = await canvas.locator('#main_photo').boundingBox();
        const x = geometry.x + 260, y = geometry.y + 180;
        for (let i = 0; i < values.length; i++) {
            await drag(canvas, [x, y + i * 65], [x + 38, y + i * 65 + 24]);
        }
        if (variant.endsWith('guides')) guideBoxes = fields.map(({id}, i) => ({
            id, x: display.x + x - 12, y: display.y + y + i * 65 - 10, width: 68, height: 48,
        }));
        const closed = canvas.waitForEvent('close', { timeout: 20000 });
        if (variant === 'manual') {
            await canvas.keyboard.press('Control+Shift+Enter');
            await canvas.locator('#ac-selection').waitFor();
            await selectAll(canvas);
            await canvas.locator('.ac-fill-result').waitFor();
            await canvas.locator('.ac-fill-result').click();
        } else if (variant.startsWith('region')) {
            await canvas.locator('#tool_web_answer_submit').hover();
            await canvas.locator('#draw_submit_region').click();
            await canvas.locator('#ac-selection').waitFor();
            await selectAll(canvas);
        } else await canvas.locator('#tool_web_answer_submit').click();
        await closed.catch(async error => {
            console.error(variant, 'status:', await canvas.locator('#ac-capture-status').textContent().catch(() => ''), 'fills:', fills.length, 'requests:', requests.map(call => call.route));
            throw error;
        });
        const calls = requests.slice(firstRequest);
        assert.deepEqual(calls.map(call => call.route), variant === 'manual' ? ['/recognize'] : ['/answer-fields', '/recognize']);
        const recognition = calls.at(-1).input;
        assert.equal(recognition.multipleFormulas, true);
        if (variant === 'manual') manualInk = recognition.png;
        else {
            assert.equal(recognition.png, manualInk, `${variant}: ordinary recognition uses identical pure ink`);
            const guided = calls[0].input.fieldBoxes?.length > 0;
            if (variant.endsWith('guides')) {
                assert.ok(guided, `${variant}: expected actual guides`);
                assert.notEqual(calls[0].input.png, recognition.png);
            } else assert.equal(calls[0].input.png, recognition.png);
        }
    }
    assert.deepEqual(fills, Array(5).fill(expected));
    const logs = fs.readdirSync(path.join(profile, 'archives'), { recursive: true }).filter(file => path.basename(file) === 'submission.json');
    assert.equal(logs.length, 4);
    for (const file of logs) {
        const log = JSON.parse(fs.readFileSync(path.join(profile, 'archives', file)));
        assert.equal(log.stage, 'filled');
        assert.deepEqual(log.converted, expected);
        assert.deepEqual(log.receipt.readback, expected);
        assert.equal(log.plainRecognition.latex, values.join(', '));
    }
    console.log('Verified manual recognition/fill, direct and region submissions, with and without guides, all three answers and archive receipts');
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
    peer?.destroy();
    if (app) await app.evaluate(({ app }) => app.exit()).catch(() => {});
    server.close();
});
