import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    rmSync,
    statfsSync,
    writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { app, autoUpdater, net } from "electron";
import {
    channelBase,
    channelUrl,
    parseChannel,
    repository,
} from "../../docs/release-channel.mjs";
import type { UpdateState } from "../../lib/annotation";
import { type RunningProfile, sameProfilePath } from "./updateProfile";

export const releaseRepository = repository;
export const updateInterval = 24 * 60 * 60 * 1000;
const failedUpdateInterval = 30 * 60 * 1000;
const channelApi = `https://api.github.com/repos/${repository}/contents/current.json?ref=release-channel`;
const windowsMirror =
    "https://124.221.144.155/annotationcapture/api/updates/windows/";
const windowsDownloadIdleTimeout = 45_000;
const windowsMirrorDownloadTimeout = 45 * 60_000;
const windowsWorkerReadyTimeout = 5 * 60_000;
export function updaterHandoff(
    powershell: string,
    worker: string,
    request: string,
) {
    for (const value of [powershell, worker, request])
        if (/["\0\r\n]/.test(value))
            throw new Error("更新路径包含不支持的命令字符，未修改软件");
    if (/[%&|<>^]/.test(powershell))
        throw new Error("系统 PowerShell 路径无效");
    const script = `& '${worker.replaceAll("'", "''")}' -Mode Apply -RequestPath '${request.replaceAll("'", "''")}'`;
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    return `start "" /b "${powershell}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}`;
}
export function newerVersion(next: string, current: string) {
    const parse = (v: string) =>
        /^\d+\.\d+\.\d+$/.test(v) ? v.split(".").map(Number) : null;
    const a = parse(next),
        b = parse(current);
    if (!a || !b) return false;
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
}
type Release = {
    tag_name: string;
    draft: boolean;
    assets: {
        name: string;
        browser_download_url: string;
        digest?: string;
        size: number;
    }[];
};
export function selectRelease(releases: Release[], current: string) {
    return (
        releases
            .filter(
                (r) =>
                    !r.draft &&
                    newerVersion(r.tag_name.replace(/^v/, ""), current),
            )
            .sort((a, b) =>
                newerVersion(a.tag_name.slice(1), b.tag_name.slice(1)) ? -1 : 1,
            )
            .map((r) => {
                const version = r.tag_name.replace(/^v/, "");
                const name = `AnnotationCapture-${version}-windows-x64.zip`;
                const asset = r.assets.find((a) => a.name === name);
                const url = `https://github.com/${releaseRepository}/releases/download/v${version}/${name}`;
                return asset &&
                    asset.browser_download_url === url &&
                    /^sha256:[a-f0-9]{64}$/.test(asset.digest ?? "") &&
                    Number.isSafeInteger(asset.size) &&
                    asset.size > 0 &&
                    asset.size < 1024 ** 3
                    ? {
                          version,
                          url,
                          sha256: asset.digest!.slice(7),
                          size: asset.size,
                      }
                    : null;
            })
            .find((r) => r !== null) ?? null
    );
}
export function updateDue(
    last: string | undefined,
    now = Date.now(),
    failed = false,
) {
    const time = Date.parse(last ?? "");
    const interval = failed ? failedUpdateInterval : updateInterval;
    return !Number.isFinite(time) || now < time || now - time >= interval;
}
type Preferences = {
    enabled: boolean;
    lastCheckedAt?: string;
    lastCheckFailed?: boolean;
    pending?: string;
};
type Options = {
    dataRoot: string;
    archiveRoot: () => string;
    worker: string;
    busy: (manual?: boolean) => boolean;
    changed: () => void;
    diagnosticLog?: (state: Pick<UpdateState, "phase" | "version">) => void;
    quit: () => void;
    testFeed?: string;
    disabled?: boolean;
    publicMac?: boolean;
};

async function readUpdateFeed(url: string, accept: string) {
    const response = await net.fetch(url, {
        headers: { Accept: accept, "User-Agent": "AnnotationCapture" },
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`发布页响应 ${response.status}`);
    const body = await response.text();
    if (body.length > 2 * 1024 * 1024) throw new Error("发布页数据过大");
    return JSON.parse(body);
}

async function readUpdateChannel() {
    try {
        return parseChannel(
            await readUpdateFeed(channelUrl, "application/json"),
        );
    } catch {
        return parseChannel(
            await readUpdateFeed(channelApi, "application/vnd.github.raw+json"),
        );
    }
}

type WindowsRelease = NonNullable<ReturnType<typeof selectRelease>>;

async function downloadWindowsPackage(
    release: WindowsRelease,
    zip: string,
    testFeed?: string,
) {
    const sources = testFeed
        ? [
              { label: "GitHub", url: new URL("/package.zip", testFeed).href },
              {
                  label: "备用源",
                  url: new URL(
                      `/updates/windows/${release.sha256}.zip`,
                      testFeed,
                  ).href,
                  mirror: true,
              },
          ]
        : [
              { label: "GitHub", url: release.url },
              {
                  label: "备用源",
                  url: `${windowsMirror}${release.sha256}.zip`,
                  mirror: true,
              },
          ];
    const failures: string[] = [];
    for (const source of sources) {
        const abort = new AbortController();
        const headersTimeout = setTimeout(
            () => abort.abort(),
            source.mirror ? 180000 : 15000,
        );
        let idleTimeout: ReturnType<typeof setTimeout> | undefined;
        try {
            const response = await net.fetch(source.url, {
                credentials: "omit",
                redirect: source.mirror ? "error" : "follow",
                signal: AbortSignal.any([
                    abort.signal,
                    AbortSignal.timeout(
                        source.mirror ? windowsMirrorDownloadTimeout : 600_000,
                    ),
                ]),
            });
            clearTimeout(headersTimeout);
            if (!response.ok || !response.body)
                throw new Error(`下载失败 ${response.status}`);
            const file = await open(zip, "wx");
            const hash = createHash("sha256");
            const reader = response.body.getReader();
            let size = 0;
            idleTimeout = setTimeout(
                () => abort.abort(new Error("安装包下载长时间无进度")),
                windowsDownloadIdleTimeout,
            );
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (value.length) idleTimeout.refresh();
                    size += value.length;
                    if (size > release.size) throw new Error("安装包大小不符");
                    hash.update(value);
                    await file.writeFile(value);
                }
            } finally {
                reader.releaseLock();
                await file.close();
            }
            if (size !== release.size || hash.digest("hex") !== release.sha256)
                throw new Error("安装包校验失败");
            return;
        } catch (error) {
            failures.push(
                `${source.label} ${error instanceof Error ? error.message : String(error)}`,
            );
            rmSync(zip, { force: true });
        } finally {
            clearTimeout(headersTimeout);
            clearTimeout(idleTimeout);
            abort.abort();
        }
    }
    throw new Error(failures.join("；"));
}

export class AnnotationUpdater {
    private prefs: Preferences = { enabled: true };
    private root: string;
    private file: string;
    private checking = false;
    private timer?: NodeJS.Timeout;
    private first?: NodeJS.Timeout;
    readonly state: UpdateState = {
        enabled: true,
        phase: "idle",
        message: "每天自动检查并安装更新，批注或识别中延后。",
    };
    constructor(private options: Options) {
        this.root = join(options.dataRoot, "Updates");
        this.file = join(this.root, "preferences.json");
        if (existsSync(this.file)) {
            try {
                this.prefs = {
                    ...this.prefs,
                    ...JSON.parse(readFileSync(this.file, "utf8")),
                };
            } catch {}
        }
        this.state.enabled = this.prefs.enabled;
        if (process.platform === "darwin" && !options.publicMac)
            this.state.message =
                "Mac 本机验收版，使用已验证的发布清单检查版本。";
        this.state.lastCheckedAt = this.prefs.lastCheckedAt;
        if (
            this.prefs.pending?.startsWith(resolve(this.root) + sep) &&
            existsSync(this.prefs.pending)
        ) {
            try {
                const request = JSON.parse(
                    readFileSync(this.prefs.pending, "utf8"),
                );
                const receipt = join(
                    dirname(this.prefs.pending),
                    "receipt.json",
                );
                if (existsSync(receipt)) {
                    const result = JSON.parse(readFileSync(receipt, "utf8"));
                    if (result.status === "installed") {
                        this.state.message = `已自动更新到 ${result.version}`;
                    } else if (result.status === "rollback-failed") {
                        this.state.message =
                            "上次更新的回滚未完成，请检查保留的程序备份。";
                    } else {
                        this.state.message =
                            "上次更新失败，已恢复旧版；可重新检查。";
                    }
                    delete this.prefs.pending;
                } else if (newerVersion(request.version, app.getVersion())) {
                    this.state.phase = "ready";
                    this.state.version = request.version;
                    this.state.message = "新版已下载，空闲时自动安装。";
                } else delete this.prefs.pending;
            } catch {
                delete this.prefs.pending;
            }
        }
    }
    get installing() {
        return this.state.phase === "installing";
    }
    public() {
        return { ...this.state };
    }
    private save() {
        mkdirSync(this.root, { recursive: true });
        writeFileSync(`${this.file}.tmp`, JSON.stringify(this.prefs, null, 2));
        renameSync(`${this.file}.tmp`, this.file);
    }
    private publish(phase: UpdateState["phase"], message: string) {
        this.state.phase = phase;
        this.state.message = message;
        this.options.diagnosticLog?.({ phase, version: this.state.version });
        this.options.changed();
    }
    setEnabled(enabled: boolean) {
        if (typeof enabled !== "boolean") throw new Error("自动更新设置无效");
        this.prefs.enabled = enabled;
        this.state.enabled = enabled;
        this.save();
        this.options.changed();
        return this.public();
    }
    start() {
        if (
            this.options.disabled ||
            !app.isPackaged ||
            (process.platform !== "win32" && process.platform !== "darwin")
        )
            return;
        const tick = () => {
            if (!this.prefs.enabled || this.installing) return;
            if (this.state.phase === "ready") {
                if (!this.options.busy()) void this.install();
            } else if (
                updateDue(
                    this.prefs.lastCheckedAt,
                    Date.now(),
                    this.prefs.lastCheckFailed === true,
                )
            ) {
                void this.check();
            }
        };
        this.first = setTimeout(tick, 30000);
        this.timer = setInterval(tick, 30000);
    }
    dispose() {
        clearTimeout(this.first);
        clearInterval(this.timer);
    }
    async check() {
        if (this.checking || this.installing || this.state.phase === "ready")
            return this.public();
        this.checking = true;
        this.prefs.lastCheckedAt = new Date().toISOString();
        this.prefs.lastCheckFailed = true;
        this.state.lastCheckedAt = this.prefs.lastCheckedAt;
        this.save();
        this.publish("checking", "正在检查发布页…");
        try {
            const value = this.options.testFeed
                ? await readUpdateFeed(
                      this.options.testFeed,
                      "application/json",
                  )
                : await readUpdateChannel();
            // Legacy feeds are confined to the isolated Windows installation tests.
            const channel =
                this.options.testFeed && Array.isArray(value)
                    ? undefined
                    : parseChannel(value);
            const releases = channel ? [channel.desktop] : value;
            if (!Array.isArray(releases)) throw new Error("发布页数据无效");
            if (process.platform === "darwin" && channel) {
                const version = channel.desktop.tag_name.slice(1);
                const mac = channel.desktop.assets.find(
                    (a) =>
                        a.name ===
                        `AnnotationCapture-${version}-macos-arm64.zip`,
                );
                if (
                    !mac ||
                    !newerVersion(version, app.getVersion()) ||
                    !this.options.publicMac
                ) {
                    const status = this.options.publicMac
                        ? "当前已是最新版本。"
                        : `Mac 本机验收版 ${app.getVersion()}，当前产品发布版本 ${channel.version}。`;
                    this.publish("current", status);
                } else {
                    this.state.version = version;
                    await this.downloadMac(version);
                }
                return this.public();
            }
            const release = selectRelease(releases, app.getVersion());
            if (!release) {
                if (
                    releases.some(
                        (r: Release) =>
                            !r.draft &&
                            newerVersion(
                                r.tag_name.replace(/^v/, ""),
                                app.getVersion(),
                            ),
                    )
                )
                    throw new Error(
                        "新版缺少可验证的 Windows 安装包，现有软件保留",
                    );
                this.publish("current", "当前已是最新版本。");
                return this.public();
            }
            this.state.version = release.version;
            this.publish("downloading", `正在下载 ${release.version}…`);
            const disk = statfsSync(this.options.dataRoot);
            if (disk.bavail * disk.bsize < 2 * 1024 ** 3)
                throw new Error("自动更新需要至少 2 GB 可用空间");
            const transaction = join(this.root, randomUUID());
            mkdirSync(transaction, { recursive: true });
            const zip = join(transaction, "update.zip");
            try {
                await downloadWindowsPackage(
                    release,
                    zip,
                    this.options.testFeed,
                );
            } catch (error) {
                rmSync(transaction, { recursive: true, force: true });
                throw error;
            }
            const requestPath = join(transaction, "request.json");
            writeFileSync(
                requestPath,
                JSON.stringify(
                    {
                        version: release.version,
                        currentVersion: app.getVersion(),
                        appRoot: dirname(app.getPath("exe")),
                        dataRoot: this.options.dataRoot,
                        archiveRoot: this.options.archiveRoot(),
                        zip,
                        sha256: release.sha256,
                        parentPid: process.pid,
                        testMode: !!this.options.testFeed,
                        transaction,
                    },
                    null,
                    2,
                ),
            );
            await promisify(execFile)(
                this.powershell(),
                [
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    this.options.worker,
                    "-Mode",
                    "Prepare",
                    "-RequestPath",
                    requestPath,
                ],
                { windowsHide: true, timeout: 180000 },
            );
            this.prefs.pending = requestPath;
            this.publish(
                "ready",
                "新版已下载，批注或识别结束且设置页不在前台时自动安装。",
            );
        } catch (error) {
            this.publish(
                "error",
                `更新未完成：${error instanceof Error ? error.message : String(error)}`,
            );
        } finally {
            this.checking = false;
            if (this.state.phase !== "error") {
                delete this.prefs.lastCheckFailed;
                this.save();
            }
        }
        return this.public();
    }
    private async downloadMac(version: string) {
        this.publish("downloading", `正在下载 ${version}…`);
        const feed = channelBase + "/mac/" + version + ".json";
        autoUpdater.setFeedURL({ url: feed, serverType: "json" });
        await new Promise<void>((ok, fail) => {
            const cleanup = () => {
                clearTimeout(timeout);
                autoUpdater.off("error", failed);
                autoUpdater.off("update-downloaded", ready);
                autoUpdater.off("update-not-available", unavailable);
            };
            const failed = (error: Error) => {
                cleanup();
                fail(error);
            };
            const ready = () => {
                cleanup();
                this.publish("ready", "新版已下载，批注与识别结束后安装。");
                ok();
            };
            const unavailable = () => {
                cleanup();
                this.publish("current", "当前已是最新版本。");
                ok();
            };
            const timeout = setTimeout(
                () => failed(Error("下载 Mac 更新超时")),
                10 * 60_000,
            );
            autoUpdater.once("error", failed);
            autoUpdater.once("update-downloaded", ready);
            autoUpdater.once("update-not-available", unavailable);
            try {
                autoUpdater.checkForUpdates();
            } catch (error) {
                failed(error as Error);
            }
        });
    }
    private powershell() {
        return join(
            process.env.SystemRoot || "C:\\Windows",
            "System32/WindowsPowerShell/v1.0/powershell.exe",
        );
    }
    async install(manual = false) {
        if (
            this.installing ||
            this.state.phase !== "ready" ||
            (!this.prefs.pending &&
                !(process.platform === "darwin" && this.options.publicMac))
        )
            return this.public();
        if (this.options.busy(manual)) {
            this.publish("ready", "批注或识别进行中，结束后再安装更新。");
            return this.public();
        }
        this.publish("installing", "正在安装更新，软件将自动重新启动…");
        try {
            if (process.platform === "darwin") {
                autoUpdater.quitAndInstall();
                return this.public();
            }
            const requestPath = this.prefs.pending!;
            const request = JSON.parse(readFileSync(requestPath, "utf8"));
            request.parentPid = process.pid;
            request.archiveRoot = this.options.archiveRoot();
            writeFileSync(requestPath, JSON.stringify(request, null, 2));
            const ready = join(dirname(requestPath), "worker-ready.json");
            rmSync(ready, { force: true });
            const output = openSync(
                join(dirname(requestPath), "worker.log"),
                "a",
            );
            let child: ReturnType<typeof spawn>;
            try {
                child = spawn(
                    join(
                        process.env.SystemRoot || "C:\\Windows",
                        "System32/cmd.exe",
                    ),
                    [
                        "/d",
                        "/s",
                        "/v:off",
                        "/c",
                        updaterHandoff(
                            this.powershell(),
                            this.options.worker,
                            requestPath,
                        ),
                    ],
                    {
                        detached: false,
                        windowsHide: true,
                        windowsVerbatimArguments: true,
                        stdio: ["ignore", output, output],
                    },
                );
            } finally {
                closeSync(output);
            }
            let failed = false;
            child.once("error", () => {
                failed = true;
            });
            child.once("exit", (code) => {
                if (code !== 0) failed = true;
            });
            child.unref();
            // Apply verifies the staged package and installed files before requesting shutdown.
            const deadline = Date.now() + windowsWorkerReadyTimeout;
            while (!existsSync(ready)) {
                if (failed || Date.now() > deadline)
                    throw new Error("更新安装器未能启动，现有软件保留");
                await new Promise((r) => setTimeout(r, 100));
            }
            this.dispose();
            this.options.quit();
        } catch (error) {
            this.publish(
                "error",
                `更新未安装：${error instanceof Error ? error.message : String(error)}`,
            );
        }
        return this.public();
    }
}
export async function acknowledgeUpdate(
    requestPath: unknown,
    profile: RunningProfile,
) {
    if (typeof requestPath !== "string") return true;
    if (
        !resolve(requestPath).startsWith(
            resolve(profile.dataRoot, "Updates") + sep,
        )
    )
        return false;
    const request = JSON.parse(readFileSync(requestPath, "utf8"));
    if (
        request.version !== app.getVersion() ||
        !sameProfilePath(request.appRoot, dirname(app.getPath("exe"))) ||
        (request.profileGuard === 1 &&
            (!sameProfilePath(request.dataRoot, profile.dataRoot) ||
                !sameProfilePath(request.archiveRoot, profile.archiveRoot)))
    )
        return false;
    const transaction = dirname(requestPath);
    const healthy = join(transaction, "healthy.json");
    writeFileSync(
        `${healthy}.tmp`,
        JSON.stringify({
            version: app.getVersion(),
            pid: process.pid,
            ...profile,
        }),
    );
    renameSync(`${healthy}.tmp`, healthy);
    if (request.profileGuard !== 1) return true;
    const deadline = Date.now() + 60000;
    const receipt = join(transaction, "receipt.json");
    while (Date.now() < deadline) {
        try {
            const outcome = JSON.parse(readFileSync(receipt, "utf8"));
            return (
                outcome.status === "installed" &&
                outcome.version === app.getVersion()
            );
        } catch {
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
    }
    return false;
}
