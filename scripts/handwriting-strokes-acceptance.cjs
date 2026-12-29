const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { openTestBoard } = require('./acceptance-whiteboard.cjs');
const { generateHandwriting, drawHandwriting, agentBrowserBatch } = require('./handwriting-strokes.cjs');

const fixtureUrl = 'http://example.test/handwriting-fixture';
const cases = [
    { name: 'fraction', text: String.raw`\frac{6}{8}`, style: 'natural', seed: 9 },
    { name: 'equal-decimal', text: '0.75', style: 'rough', seed: 33 },
    { name: 'radical', text: String.raw`\frac{1}{\sqrt{2}}`, style: 'clear', seed: 6 },
    { name: 'rationalized', text: String.raw`\frac{\sqrt{2}}{2}`, style: 'rough', seed: 82 },
    { name: 'factored', text: '-3(x-2)', style: 'natural', seed: 5 },
    { name: 'expanded', text: '-3x+6', style: 'rough', seed: 17 },
    { name: 'integral', text: String.raw`\int_0^1 2x dx`, style: 'natural', seed: 58 },
    { name: 'multiple', text: 'x²-4\n-0.08', style: 'rough', seed: 91 },
    { name: 'set', text: String.raw`\left\{1,2\right\}`, style: 'natural', seed: 31 },
    { name: 'text', text: 'no solution', style: 'clear', seed: 4 },
];

function verifyGeneration() {
    const box = { x: 20, y: 30, width: 280, height: 150 };
    for (const sample of cases) {
        const data = generateHandwriting(sample.text, { box, ...sample });
        assert.ok(data.strokes.length > 0, sample.name);
        assert.deepEqual(data, generateHandwriting(sample.text, { box, ...sample }), `Same seed: ${sample.name}`);
        assert.ok(data.bounds.left >= box.x && data.bounds.right <= box.x + box.width, sample.name);
        assert.ok(data.bounds.top >= box.y && data.bounds.bottom <= box.y + box.height, sample.name);
        assert.ok(data.strokes.every(stroke => stroke.length >= 2), sample.name);
        const batch = agentBrowserBatch(data);
        assert.equal(batch.filter(command => command[1] === 'down').length, data.strokes.length);
        assert.equal(batch.filter(command => command[1] === 'up').length, data.strokes.length);
        assert.ok(batch.every(command => command[0] === 'mouse'), 'Batch exclusively replays physical pen input');
    }
    const sameValue = sample => generateHandwriting('47.025', { box, seed: sample, style: 'rough' });
    assert.notDeepEqual(sameValue(1), sameValue(2), 'Different seeds generate visibly different paths');
    const ascii = generateHandwriting('x^{12}', { box, style: 'clear' });
    assert.deepEqual(ascii, generateHandwriting('x¹²', { box, style: 'clear' }));
    assert.throws(() => generateHandwriting(String.raw`\frac{3}{`, { box }), /Unclosed|Missing/);
    assert.throws(() => generateHandwriting('你好', { box }), /Unsupported/);
}

async function actualInk(board, handwriting) {
    const rect = await board.boundingBox();
    return board.evaluate((canvas, { rect, limits }) => {
        const sx = canvas.width / rect.width, sy = canvas.height / rect.height;
        const x = Math.max(0, Math.floor((limits.left - rect.x - 4) * sx));
        const y = Math.max(0, Math.floor((limits.top - rect.y - 4) * sy));
        const right = Math.min(canvas.width, Math.ceil((limits.right - rect.x + 4) * sx));
        const bottom = Math.min(canvas.height, Math.ceil((limits.bottom - rect.y + 4) * sy));
        const data = canvas.getContext('2d').getImageData(x, y, right - x, bottom - y).data;
        let count = 0;
        for (let index = 0; index < data.length; index += 4) {
            if (data[index] > data[index + 1] + 45 && data[index + 3] > 60) count++;
        }
        return count;
    }, { rect, limits: handwriting.bounds });
}

// Export the real pointer-drawn canvas, cropped around ink on an opaque white
// background. The temporary image canvas never modifies the board itself.
async function inkPng(board) {
    const result = await board.evaluate(canvas => {
        const { width, height } = canvas;
        const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
        let left = width, top = height, right = -1, bottom = -1;
        for (let offset = 0; offset < data.length; offset += 4) {
            if (data[offset] <= data[offset + 1] + 45 || data[offset + 3] <= 60) continue;
            const x = (offset / 4) % width, y = Math.floor(offset / 4 / width);
            left = Math.min(left, x); right = Math.max(right, x);
            top = Math.min(top, y); bottom = Math.max(bottom, y);
        }
        if (right < left || bottom < top) throw Error('No drawn ink to export');
        const pad = 12;
        left = Math.max(0, left - pad); top = Math.max(0, top - pad);
        right = Math.min(width - 1, right + pad); bottom = Math.min(height - 1, bottom + pad);
        const crop = canvas.ownerDocument.createElement('canvas');
        crop.width = right - left + 1; crop.height = bottom - top + 1;
        const ctx = crop.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, crop.width, crop.height);
        ctx.drawImage(canvas, left, top, crop.width, crop.height, 0, 0, crop.width, crop.height);
        return crop.toDataURL('image/png');
    });
    return Buffer.from(result.slice('data:image/png;base64,'.length), 'base64');
}

function loadCorpus(file) {
    const samples = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(Array.isArray(samples) && samples.length > 0, 'Corpus array is required');
    const names = new Set();
    for (const sample of samples) {
        assert.match(sample.name, /^[a-z0-9][a-z0-9-]{0,59}$/);
        assert.ok(!names.has(sample.name), 'Duplicate corpus sample');
        names.add(sample.name);
        assert.equal(typeof sample.text, 'string');
        assert.ok(Number.isSafeInteger(sample.seed));
        assert.ok(['clear', 'natural', 'rough'].includes(sample.style));
        // Validate all expressions before launching the browser.
        generateHandwriting(sample.text, { ...sample, box: { x: 0, y: 0, width: 360, height: 200 } });
    }
    return samples;
}

async function main() {
    const { values } = parseArgs({ options: { corpus: { type: 'string' }, output: { type: 'string' } } });
    assert.equal(Boolean(values.corpus), Boolean(values.output), 'Use --corpus and --output together');
    const corpus = values.corpus ? loadCorpus(values.corpus) : null;
    if (corpus) {
        fs.mkdirSync(values.output, { recursive: true });
        for (const file of ['samples.json', ...corpus.map(sample => `${sample.name}.png`)])
            assert.ok(!fs.existsSync(path.join(values.output, file)), `Output already exists: ${file}`);
    }
    verifyGeneration();
    const { browser, dispose } = await openTestBoard({ width: 1200, height: 800 }, { fixtureHosts: ['http://example.test/*'] });
    try {
        // No real learning site or learner identity is accessed by this fixture.
        await browser.route('http://**/*', route => route.request().url().split('?')[0] === fixtureUrl
            ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><main><h1>Original handwriting fixture</h1><p>Independent expressions for acceptance.</p></main>' })
            : route.abort());
        await browser.route('https://**/*', route => route.abort());
        const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker');
        const options = await browser.newPage();
        await options.goto(new URL('options.html', worker.url()).href);
        await options.evaluate(() => chrome.storage.local.set({ whiteboardLanguage: 'en' }));
        const page = browser.pages()[0];
        await page.goto(fixtureUrl);
        await page.bringToFront();
        async function open(mode) {
            const opened = await options.evaluate(async ({ fixtureUrl, mode }) => {
                const [tab] = await chrome.tabs.query({ url: fixtureUrl });
                const { openBoard } = await import('./whiteboard-worker.mjs');
                return openBoard(tab, mode);
            }, { fixtureUrl: page.url(), mode });
            assert.equal(opened, true);
            for (let attempt = 0; attempt < 100; attempt++) {
                for (const frame of page.frames().filter(frame => frame.url().includes('whiteboard.html'))) {
                    const element = await frame.frameElement();
                    if (!await element.evaluate((node, mode) => !node.hidden && node.classList.contains(mode) && node.style.visibility === 'visible', mode)) continue;
                    const board = frame.locator('#board');
                    await board.waitFor();
                    await board.hover({ position: { x: 25, y: 110 } });
                    await board.evaluate(() => new Promise(requestAnimationFrame));
                    return board;
                }
                await page.waitForTimeout(50);
            }
            throw Error(`No visible ${mode} canvas`);
        }
        async function drawSample(board, sample, box) {
            const data = generateHandwriting(sample.text, { box, ...sample });
            assert.equal(await actualInk(board, data), 0, `No prior ink in ${sample.name}`);
            await drawHandwriting(page.mouse, data, { steps: 4 });
            await page.waitForFunction(() => !!document.querySelector('[data-annotation-board]'));
            await board.evaluate(() => new Promise(requestAnimationFrame));
            const pixels = await actualInk(board, data);
            assert.ok(pixels > 35, `Real ink in ${sample.name}, got ${pixels} pixels`);
            console.log(`${sample.name}: ${data.strokes.length} strokes, ${pixels} ink pixels`);
        }

        if (corpus) {
            for (const [index, sample] of corpus.entries()) {
                // One fresh document and canvas for every independent OCR input.
                await page.goto(`${fixtureUrl}?sample=${index}`);
                const board = await open('page');
                const area = await board.boundingBox();
                assert.equal(await actualInk(board, { bounds: { left: area.x, top: area.y,
                    right: area.x + area.width, bottom: area.y + area.height } }), 0, 'Independent corpus board must start empty');
                await drawSample(board, sample, { x: area.x + 80, y: area.y + 125, width: 360, height: 205 });
                fs.writeFileSync(path.join(values.output, `${sample.name}.png`), await inkPng(board), { flag: 'wx' });
            }
            const manifest = corpus.map(({ name, text, style, seed }) => ({ file: `${name}.png`, text, style, seed }));
            fs.writeFileSync(path.join(values.output, 'samples.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
            console.log(`Exported ${corpus.length} independent pure-ink fixtures.`);
            return;
        }

        const overlay = await open('page');
        const area = await overlay.boundingBox();
        const cellWidth = (area.width - 100) / 5;
        const cellHeight = (area.height - 190) / 2;
        for (const [index, sample] of cases.entries()) {
            await drawSample(overlay, sample, {
                x: area.x + 50 + (index % 5) * cellWidth + 12,
                y: area.y + 110 + Math.floor(index / 5) * cellHeight + 12,
                width: cellWidth - 24, height: cellHeight - 24,
            });
        }
        const output = process.env.ANNOTATION_EVIDENCE;
        if (output) {
            fs.mkdirSync(output, { recursive: true });
            await page.screenshot({ path: path.join(output, 'handwriting-overlay-fixture.png') });
        }
        await page.goto(`${fixtureUrl}?paper`);
        const paper = await open('paper');
        const pane = await paper.boundingBox();
        await drawSample(paper, { name: 'split-mixed-answer', text: String.raw`\frac{-3}{4}` + '\n' + String.raw`\sqrt{5}`, style: 'natural', seed: 87 },
            { x: pane.x + 24, y: pane.y + 115, width: pane.width - 48, height: 240 });
        if (output) await page.screenshot({ path: path.join(output, 'handwriting-split-fixture.png') });
        console.log('Handwriting generator and actual whiteboard pointer replay PASS (isolated, no recognition service used).');
    } finally {
        await dispose();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
