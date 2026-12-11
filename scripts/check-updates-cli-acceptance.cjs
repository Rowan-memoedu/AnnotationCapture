const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { prepareProfile } = require("./acceptance-window.cjs");

function exited(child) {
    const alreadyExited = child.exitCode !== null || child.signalCode !== null;
    if (alreadyExited) return Promise.resolve([child.exitCode, child.signalCode]);
    const cancel = new AbortController();
    const timer = setTimeout(() => cancel.abort(), 15000);
    return once(child, "exit", { signal: cancel.signal }).finally(() => clearTimeout(timer));
}

async function main() {
    const root = process.env.ANNOTATION_EVIDENCE || (process.platform === "win32"
        ? "D:/Artifacts/AnnotationCapture/update-cli"
        : tmpdir());
    fs.mkdirSync(root, { recursive: true });
    const profile = fs.mkdtempSync(path.join(root, "profile-"));
    prepareProfile(profile);
    const settings = path.join(profile, "Updates", "preferences.json");
    const checks = [];
    const server = http.createServer((_request, response) => {
        checks.push(Date.now());
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end("[]");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    const executable = process.env.ANNOTATION_EXE || require("electron");
    const args = [
        ...(process.env.ANNOTATION_EXE ? [] : [path.resolve(__dirname, "..")]),
        "--userData", profile, "--testMode",
        "--updateTestFeed", `http://127.0.0.1:${server.address().port}/releases`,
    ];
    const launch = (command) => spawn(executable, [...args, command], { windowsHide: true, stdio: "ignore" });
    let primary, secondary;
    async function check(count) {
        const deadline = Date.now() + 15000;
        while (checks.length < count && Date.now() < deadline) {
            assert.equal(primary.exitCode, null, "The original application exited");
            await delay(50);
        }
        assert.equal(checks.length, count);
        const prefs = JSON.parse(fs.readFileSync(settings, "utf8"));
        return prefs.lastCheckedAt;
    }
    try {
        primary = launch("--check-updates");
        const first = await check(1);
        // Let the original instance finish reading the empty release feed.
        await delay(250);
        secondary = launch("--check-updates");
        const secondaryExit = exited(secondary);
        const second = await check(2);
        assert.deepEqual(await secondaryExit, [0, null]);
        assert.ok(Date.parse(second) > Date.parse(first));
        assert.equal(primary.exitCode, null);
        if (process.platform === "darwin" || process.platform === "win32") {
            secondary = launch("--quit-for-update");
            assert.deepEqual(await exited(secondary), [0, null]);
            assert.deepEqual(await exited(primary), [0, null]);
            secondary = launch("--quit-for-update");
            assert.deepEqual(await exited(secondary), [0, null]);
            assert.equal(checks.length, 2, "A quit request with no running instance started the updater");
        }
        console.log(JSON.stringify({ passed: true, coldStart: first, existingInstance: second, quitForUpdate: ["darwin", "win32"].includes(process.platform) }));
    } finally {
        secondary?.kill();
        primary?.kill();
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
