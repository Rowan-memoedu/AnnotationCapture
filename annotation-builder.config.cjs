const path = require("node:path");
const artifacts = require("./scripts/artifacts.cjs");
const publicMac = process.env.ANNOTATION_MAC_DISTRIBUTION === "public";
const sourceCommit = require("node:child_process").execFileSync("git", ["rev-parse", "HEAD"], { cwd: __dirname, encoding: "utf8" }).trim();

module.exports = {
    appId: "edu.memo.annotationcapture",
    productName: "AnnotationCapture",
    executableName: "AnnotationCapture",
    copyright: "eSearch contributors and AnnotationCapture contributors",
    directories: { app: path.join(artifacts, "package"), output: path.join(artifacts, "release") },
    files: ["out/**/*", "!out/native/**/*", "assets/logo/**/*", "lib/translate/*.json", "package.json", "LICENSE", "README.md", "README.eSearch.md", "THIRD_PARTY_NOTICES.md", "THIRD_PARTY_LICENSES.txt", "!node_modules/**/*"],
    asar: true,
    extraResources: [
        { from: path.join(artifacts, "browser"), to: "math-academy-extension" },
        { from: path.join(artifacts, "package/calculator"), to: "calculator" },
    ],
    afterPack: "./scripts/update-manifest.cjs",
    npmRebuild: false,
    electronVersion: "44.9.3",
    win: {
        icon: "assets/logo/icon.ico", target: ["zip"], signAndEditExecutable: false,
        artifactName: "AnnotationCapture-${version}-windows-x64.${ext}",
        extraResources: [
            { from: "src/main/update-worker.ps1", to: "update-worker.ps1" },
            { from: "scripts/repair-edge-extension.ps1", to: "repair-edge-extension.ps1" },
            { from: "src/main/startup-worker.ps1", to: "startup-worker.ps1" },
            { from: "out/native/ScreenFrame.exe", to: "ScreenFrame.exe" },
            { from: "out/native/MathAcademyHost.exe", to: "MathAcademyHost.exe" },
        ],
    },
    mac: {
        icon: "assets/logo/icon.icns", target: ["zip"],
        artifactName: "AnnotationCapture-${version}-macos-${arch}.${ext}",
        category: "public.app-category.education",
        extraResources: [
            { from: "out/native/math-academy-host", to: "math-academy-host" },
            { from: "out/native/clipboard-probe", to: "clipboard-probe" },
        ],
        extendInfo: { NSScreenCaptureUsageDescription: "为你选中的屏幕生成批注画布。", ACLocalUpdateProtocol: 1, ACSourceCommit: sourceCommit },
        ...(publicMac ? { forceCodeSigning: true, notarize: true } : { identity: "-", hardenedRuntime: false, notarize: false }),
    },
};
