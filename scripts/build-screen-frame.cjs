const { execFileSync } = require('node:child_process');
const { chmodSync, copyFileSync, mkdirSync } = require('node:fs');
const path = require('node:path');

if (process.platform === 'win32') {
    const target = path.resolve('out/native/ScreenFrame.exe');
    mkdirSync(path.dirname(target), {recursive:true});
    const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
    execFileSync(compiler, ['/nologo', '/target:exe', '/optimize+', '/unsafe', '/platform:x64',
        '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll', '/out:' + target,
        path.resolve('native/ScreenFrame.cs'), path.resolve('native/GraspWindow.cs')], {stdio:'inherit', windowsHide:true});
    const test = path.resolve('out/native/TestGraspWindow.exe');
    execFileSync(compiler, ['/nologo', '/target:exe', '/reference:System.Windows.Forms.dll',
        '/out:' + test, path.resolve('native/GraspWindow.cs'), path.resolve('scripts/test-grasp-window.cs')], {stdio:'inherit', windowsHide:true});
    execFileSync(test, [], {stdio:'inherit', windowsHide:true});
    execFileSync(compiler, ['/nologo', '/target:exe', '/optimize+', '/platform:x64',
        '/out:' + path.resolve('out/native/MathAcademyHost.exe'), path.resolve('native/MathAcademyHost.cs')], {stdio:'inherit', windowsHide:true});
} else if (process.platform === 'darwin') {
    const target = path.resolve('out/native/math-academy-host');
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.resolve('native/math-academy-host.sh'), target);
    chmodSync(target, 0o755);
    const probe = path.resolve('out/native/clipboard-probe');
    execFileSync('clang', ['-fobjc-arc', '-framework', 'AppKit', '-framework', 'CoreGraphics', '-o',
        probe, path.resolve('native/ClipboardProbe.m'), path.resolve('native/GraspWindow.m')], {stdio:'inherit'});
    execFileSync(probe, ['--test-grasp-window'], {stdio:'inherit'});
}
