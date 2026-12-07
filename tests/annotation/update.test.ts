import { createHash } from "node:crypto";
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ getVersion: vi.fn(), getPath: vi.fn() }));
const fetchUpdate = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ app, net: { fetch: fetchUpdate } }));
vi.mock("node:child_process", () => ({
    execFile: (
        _exe: string,
        _args: string[],
        _options: object,
        done: (error: null) => void,
    ) => done(null),
}));

import {
    AnnotationUpdater,
    acknowledgeUpdate,
    newerVersion,
    selectRelease,
    updateDue,
    updateInterval,
    updaterHandoff,
} from "../../src/main/annotationUpdate";

describe("portable update release policy", () => {
    it("acknowledges the active profile and waits for installer verification", async () => {
        const root = await mkdtemp(
            join(tmpdir(), "annotation-update-receipt-"),
        );
        vi.useFakeTimers();
        try {
            const tx = join(root, "Updates", "fixture");
            mkdirSync(tx, { recursive: true });
            const request = join(tx, "request.json");
            const health = join(tx, "healthy.json");
            const profile = {
                dataRoot: root,
                archiveRoot: join(root, "Archive"),
                loggedIn: true,
            };
            app.getVersion.mockReturnValue("2.0.0");
            app.getPath.mockReturnValue(
                join(root, "App", "AnnotationCapture.exe"),
            );
            writeFileSync(
                request,
                JSON.stringify({
                    ...profile,
                    archiveRoot: join(root, "Other"),
                    appRoot: join(root, "App"),
                    version: "2.0.0",
                    profileGuard: 1,
                }),
            );
            await expect(acknowledgeUpdate(request, profile)).resolves.toBe(
                false,
            );
            expect(existsSync(health)).toBe(false);
            writeFileSync(
                request,
                JSON.stringify({
                    ...profile,
                    appRoot: join(root, "App"),
                    version: "2.0.0",
                    profileGuard: 1,
                }),
            );
            const verified = acknowledgeUpdate(request, profile);
            expect(JSON.parse(readFileSync(health, "utf8"))).toMatchObject(
                profile,
            );
            expect(vi.getTimerCount()).toBe(1);
            writeFileSync(
                join(tx, "receipt.json"),
                JSON.stringify({ status: "installed", version: "2.0.0" }),
            );
            await vi.advanceTimersByTimeAsync(250);
            await expect(verified).resolves.toBe(true);
        } finally {
            vi.useRealTimers();
            await rm(root, { recursive: true, force: true });
        }
    });
    it("encodes Unicode, spaces and shell characters as literal paths", () => {
        const command = updaterHandoff(
            "C:\\Windows\\powershell.exe",
            "D:\\软件 & 文件\\worker.ps1",
            "D:\\数'据%\\request.json",
        );
        const script = Buffer.from(
            command.split("-EncodedCommand ")[1],
            "base64",
        ).toString("utf16le");
        expect(script).toContain("'D:\\软件 & 文件\\worker.ps1'");
        expect(script).toContain("'D:\\数''据%\\request.json'");
        expect(command).not.toContain("& 文件");
        for (const part of ['x" y', "x\nnext", "x\0next"])
            expect(() => updaterHandoff("ps", part, "request")).toThrow();
    });
    it("checks at most once daily and catches up after clock changes", () => {
        const now = Date.now();
        expect(updateDue(undefined, now)).toBe(true);
        expect(updateDue(new Date(now - 1000).toISOString(), now)).toBe(false);
        expect(
            updateDue(new Date(now - updateInterval).toISOString(), now),
        ).toBe(true);
        expect(updateDue(new Date(now + 1000).toISOString(), now)).toBe(true);
        expect(
            updateDue(new Date(now - 29 * 60000).toISOString(), now, true),
        ).toBe(false);
        expect(
            updateDue(new Date(now - 30 * 60000).toISOString(), now, true),
        ).toBe(true);
    });
    it("does not downgrade or accept malformed versions", () => {
        expect(newerVersion("0.4.10", "0.4.9")).toBe(true);
        for (const version of [
            "0.4.1",
            "0.3.9",
            "../1.0.0",
            "1.0",
            "1.0.0-beta",
        ])
            expect(newerVersion(version, "0.4.1")).toBe(false);
    });
    it("requires a published matching asset, fixed repository and SHA256", () => {
        const release = (v: string) => ({
            tag_name: `v${v}`,
            draft: false,
            assets: [
                {
                    name: `AnnotationCapture-${v}-windows-x64.zip`,
                    browser_download_url: `https://github.com/Rowan-memoedu/AnnotationCapture/releases/download/v${v}/AnnotationCapture-${v}-windows-x64.zip`,
                    digest: `sha256:${"a".repeat(64)}`,
                    size: 123,
                },
            ],
        });
        expect(
            selectRelease([release("0.4.3"), release("0.4.2")], "0.4.1")
                ?.version,
        ).toBe("0.4.3");
        const r = release("0.4.4");
        r.assets[0].browser_download_url = "https://evil.example/app.zip";
        expect(selectRelease([r], "0.4.1")).toBe(null);
        r.assets[0].browser_download_url =
            release("0.4.4").assets[0].browser_download_url;
        r.assets[0].digest = "";
        expect(selectRelease([r], "0.4.1")).toBe(null);
        expect(
            selectRelease([{ ...release("0.4.4"), draft: true }], "0.4.1"),
        ).toBe(null);
    });

    it.each([true, false])(
        "tries the verified mirror after the CDN fails, valid bytes = %s",
        async (valid) => {
            if (process.platform === "darwin") return;
            const dir = await mkdtemp(
                join(tmpdir(), "annotation-update-mirror-"),
            );
            const packageBytes = "Windows ZIP fixture";
            const sha = createHash("sha256").update(packageBytes).digest("hex");
            const version = "1.2.3";
            const name = `AnnotationCapture-${version}-windows-x64.zip`;
            const tag = `v${version}`;
            const releases = {
                schema: 1,
                version,
                source: "a".repeat(40),
                desktop: {
                    tag_name: tag,
                    draft: false,
                    assets: [
                        name,
                        `AnnotationCapture-${version}-source.zip`,
                        "build-info.json",
                        "SHA256SUMS.txt",
                    ].map((name) => ({
                        name,
                        browser_download_url: `https://github.com/Rowan-memoedu/AnnotationCapture/releases/download/${tag}/${name}`,
                        digest: `sha256:${sha}`,
                        size: packageBytes.length,
                    })),
                },
            };
            app.getVersion.mockReturnValue("1.2.2");
            app.getPath.mockReturnValue(
                join(dir, "App", "AnnotationCapture.exe"),
            );
            const timeout = vi.spyOn(AbortSignal, "timeout");
            fetchUpdate
                .mockReset()
                .mockRejectedValueOnce(new Error("raw host blocked"))
                .mockResolvedValueOnce(Response.json(releases))
                .mockRejectedValueOnce(
                    new Error("release-assets connection refused"),
                )
                .mockResolvedValueOnce(
                    new Response(
                        valid ? packageBytes : `X${packageBytes.slice(1)}`,
                    ),
                );
            try {
                const updater = new AnnotationUpdater({
                    dataRoot: dir,
                    archiveRoot: () => join(dir, "Archive"),
                    worker: "fixture",
                    busy: () => false,
                    changed: vi.fn(),
                    quit: vi.fn(),
                });
                const result = await updater.check();
                const calls = fetchUpdate.mock.calls;
                expect(calls.map(([url]) => new URL(url).hostname)).toEqual([
                    "raw.githubusercontent.com",
                    "api.github.com",
                    "github.com",
                    "124.221.144.155",
                ]);
                expect(calls[1][0]).toContain(
                    "/contents/current.json?ref=release-channel",
                );
                expect(calls[3][0]).toContain(`/updates/windows/${sha}.zip`);
                expect(calls[3][1]).toMatchObject({
                    credentials: "omit",
                    redirect: "error",
                });
                expect(timeout.mock.calls.flat()).toEqual([
                    15_000, 15_000, 600_000, 2_700_000,
                ]);
                const updateDir = join(dir, "Updates");
                const prefs = JSON.parse(
                    readFileSync(join(updateDir, "preferences.json"), "utf8"),
                );
                if (valid) {
                    expect(result.phase).toBe("ready");
                    expect(prefs.lastCheckFailed).toBeUndefined();
                } else {
                    expect(result.phase).toBe("error");
                    expect(result.message).toContain("安装包校验失败");
                    expect(prefs.lastCheckFailed).toBe(true);
                    expect(prefs.pending).toBeUndefined();
                    expect(readdirSync(updateDir)).toEqual([
                        "preferences.json",
                    ]);
                }
            } finally {
                timeout.mockRestore();
                await rm(dir, { recursive: true, force: true });
            }
        },
    );
});
