const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { prepareProfile, isolateWindow } = require('./acceptance-window.cjs');

const root = fs.mkdtempSync(path.join(process.env.ANNOTATION_EVIDENCE || os.tmpdir(), 'ac-history-'));
const data = path.join(root, 'profile');
const archive = path.join(root, 'Archive');
const fixture = path.join(root, 'fixture.png');
prepareProfile(data, { archiveRetentionDays: 0, whiteboard: { enabled: false, autoOpen: false } });
function png(width, height) {
    const chunk = (type, bytes) => {
        const body = Buffer.concat([Buffer.from(type), bytes]);
        let crc = 0xffffffff;
        for (const value of body) {
            crc ^= value;
            for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
        }
        const head = Buffer.alloc(4), tail = Buffer.alloc(4);
        head.writeUInt32BE(bytes.length); tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
        return Buffer.concat([head, body, tail]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
    const pixels = Buffer.alloc((width * 4 + 1) * height, 255);
    for (let row = 0; row < height; row++) pixels[row * (width * 4 + 1)] = 0;
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
fs.writeFileSync(fixture, png(1200, 800));
let app, page;
async function launch() {
    const executablePath = process.env.ANNOTATION_EXE || path.resolve('node_modules/electron/dist', process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron.exe');
    app = await _electron.launch({ executablePath, args: [...(process.env.ANNOTATION_EXE ? [] : ['.']), '--testMode', '--userData', data, '--archiveRoot', archive, '--input', fixture] });
    page = await app.firstWindow();
    await page.waitForFunction(() => document.body.dataset.acReady === 'true');
    if (process.platform === 'win32') await isolateWindow(app, page);
    await page.locator('#draw_free').click();
}
async function stop() {
    if (app) { await app.evaluate(({ app }) => app.exit()); app = undefined; }
}
async function stroke(x, y) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 100, y + 40, { steps: 8 });
    await page.mouse.up();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function canvasHash() {
    return page.locator('#draw_photo').evaluate(canvas => require('node:crypto').createHash('sha256').update(canvas.toDataURL()).digest('hex'));
}
async function finish() {
    const closed = page.waitForEvent('close');
    await page.keyboard.down('Escape');
    await closed;
}
function records() {
    if (!fs.existsSync(archive)) return [];
    return fs.readdirSync(archive).flatMap(day => fs.readdirSync(path.join(archive, day)).map(id => {
        const directory = path.join(archive, day, id);
        return { ...JSON.parse(fs.readFileSync(path.join(directory, 'capture.json'))), png: fs.readFileSync(path.join(directory, 'capture.png')), annotations: JSON.parse(fs.readFileSync(path.join(directory, 'annotations.json'))) };
    })).sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
}
async function preview(record) {
    const expected = `data:image/png;base64,${record.png.toString('base64')}`;
    await page.waitForFunction(expected => {
        const image = document.querySelector('#ac-history-image');
        return image.src === expected && !image.hidden && image.naturalWidth > 0;
    }, expected);
}
(async () => {
    await launch();
    await page.locator('#ac-history-previous').click();
    await page.waitForFunction(() => document.querySelector('#ac-history-navigation').textContent.includes('暂无历史记录'));
    await page.mouse.move(300, 240);
    await page.mouse.down();
    await page.mouse.move(400, 280, { steps: 8 });
    await page.keyboard.press('Escape');
    assert.match(await page.locator('#ac-capture-status').innerText(), /抬笔/);
    const closed = page.waitForEvent('close');
    await page.mouse.up();
    await closed;
    assert.equal(records().length, 1);
    await stop();

    await launch();
    await stroke(500, 320);
    await finish();
    const original = records();
    assert.equal(original.length, 2);
    assert.notEqual(original[0].sha256, original[1].sha256);
    await stop();

    await launch();
    await stroke(650, 420);
    const before = await canvasHash();
    const group = await page.locator('#ac-history-navigation').boundingBox();
    const collapse = await page.locator('#ac-collapse-settings').boundingBox();
    assert.ok(group.x < collapse.x, 'History controls are the leftmost group');
    await page.locator('#ac-history-previous').click();
    await preview(original[0]);
    await page.keyboard.press('ArrowUp');
    await preview(original[1]);
    assert.equal(await page.locator('#ac-history-previous').isDisabled(), true);
    await page.locator('#ac-history-next').click();
    await preview(original[0]);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => !document.querySelector('#ac-history-preview').open);
    assert.equal(await canvasHash(), before);
    await page.keyboard.press('ArrowUp');
    await preview(original[0]);
    await finish();
    const after = records();
    assert.equal(after.length, 3);
    assert.notEqual(after[0].sha256, original[0].sha256);
    assert.notEqual(after[0].sha256, original[1].sha256);
    assert.ok(after[0].annotations.canvas.objects.length > 0);
    assert.deepEqual(after.slice(1).map(record => record.sha256), original.map(record => record.sha256));
    await stop();

    await launch();
    await stroke(400, 400);
    const unsaved = await canvasHash();
    const unavailable = path.join(root, 'invalid-archive-root');
    fs.writeFileSync(unavailable, 'occupied');
    async function setArchive(archiveRoot) {
        await page.evaluate(async archiveRoot => {
            const { ipcRenderer } = require('electron');
            const { config } = await ipcRenderer.invoke('annotation:state');
            await ipcRenderer.invoke('annotation:configure', { ...config, archiveRoot });
        }, archiveRoot);
    }
    await setArchive(unavailable);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#ac-capture-status').textContent.includes('画布已保留'));
    assert.equal(await canvasHash(), unsaved);
    assert.equal(records().length, 3);
    await setArchive(archive);
    await finish();
    assert.equal(records().length, 4);
    console.log('ARCHIVE_HISTORY_ACCEPTANCE_PASSED', JSON.stringify({ archived: 4, restart: true, keyboard: true, buttons: true, currentInkPreserved: true, lastStroke: true, retry: true }));
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(stop);
