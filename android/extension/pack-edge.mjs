import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

const [source, browser, key, output] = process.argv.slice(2);
if (![source, browser, key, output].every((p) => p && path.isAbsolute(p))) {
    throw Error(
        "Pass absolute paths for the Chromium build, browser executable, private development key and output CRX",
    );
}
for (const dir of [source, path.dirname(output)]) {
    const relative = path.relative(dir, key);
    if (
        relative === "" ||
        (!relative.startsWith(".." + path.sep) &&
            relative !== ".." &&
            !path.isAbsolute(relative))
    )
        throw Error(
            "Keep the signing key outside build and delivery directories",
        );
}
await mkdir(path.dirname(key), { recursive: true });
try {
    await readFile(key);
} catch (error) {
    if (error.code !== "ENOENT") throw error;
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
    await writeFile(key, privateKey.export({ type: "pkcs8", format: "pem" }), {
        flag: "wx",
        mode: 0o600,
    });
}
const scratch = await mkdtemp(path.join(tmpdir(), "annotation-edge-"));
try {
    const extension = path.join(scratch, "extension");
    await mkdir(extension);
    for (const file of [
        "manifest.json",
        "background.js",
        "popup.html",
        "popup.js",
        "LICENSE",
    ])
        await cp(path.join(source, file), path.join(extension, file));
    execFileSync(
        browser,
        [
            "--no-first-run",
            "--no-startup-window",
            "--disable-gpu",
            "--user-data-dir=" + path.join(scratch, "profile"),
            "--pack-extension=" + extension,
            "--pack-extension-key=" + key,
        ],
        { windowsHide: true, timeout: 45000, stdio: "pipe" },
    );
    const bytes = await readFile(extension + ".crx");
    assert.equal(bytes.toString("ascii", 0, 4), "Cr24");
    assert.equal(bytes.readUInt32LE(4), 3);
    const archiveStart = 12 + bytes.readUInt32LE(8);
    assert.ok(
        archiveStart < bytes.length &&
            bytes.readUInt32LE(archiveStart) === 0x04034b50,
        "Missing extension ZIP payload",
    );
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, bytes, { flag: "wx" });
    console.log("Edge CRX3 produced", path.basename(output));
} finally {
    await rm(scratch, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 150,
    });
}
