const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const path = require('node:path');

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Run only on a disposable GitHub Actions desktop');

if (!process.versions.electron) {
    execFileSync(require('electron'), [__filename], { stdio: 'inherit', timeout: 30000, windowsHide: true });
} else {
    const { app, clipboard } = require('electron');
    app.setPath('userData', path.join(process.env.RUNNER_TEMP, 'annotation-native-clipboard'));
    const windows = process.platform === 'win32';
    assert.ok(windows || process.platform === 'darwin');
    const helper = path.resolve('out/native', windows ? 'ScreenFrame.exe' : 'clipboard-probe');
    const options = { encoding: 'utf8', timeout: 4000, windowsHide: true };
    const probe = argument => execFileSync(helper, [argument], options).trim();
    const digest = text => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
    const variants = ['CAS clipboard ± √3\n第2行', 'New clipboard value 0.731'];

    app.whenReady().then(async () => {
        let revision = probe('--clipboard-snapshot').split(' ')[0];
        for (const text of variants) {
            await clipboard.writeText(text);
            const [current, fingerprint] = probe('--clipboard-snapshot').split(' ');
            assert.notEqual(current, revision);
            assert.equal(fingerprint, digest(text));
            const independent = windows
                ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
                    '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); [Console]::Write((Get-Clipboard -Raw))'], options)
                : execFileSync('/usr/bin/pbpaste', ['-Prefer', 'txt'], options);
            assert.equal(digest(independent), digest(text));
            revision = current;
        }
        console.log('Two Electron writes confirmed by native probe and independent system reader');
        app.exit(0);
    }).catch(error => {
        console.error(error.message);
        app.exit(1);
    });
}
