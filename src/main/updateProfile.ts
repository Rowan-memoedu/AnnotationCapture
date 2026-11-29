import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export type RunningProfile = {
    dataRoot: string;
    archiveRoot: string;
    loggedIn: boolean;
};

export function windowsProfileFile(appRoot: string) {
    const identity = `${process.env.USERDOMAIN ?? ""}\\${userInfo().username}`;
    const key = createHash("sha256")
        .update(identity.toLowerCase())
        .digest("hex")
        .slice(0, 24);
    return join(appRoot, `annotation-profile-${key}.json`);
}

export function windowsDataRoot(
    file: string,
    appRoot: string,
    requested: string | undefined,
    fallback: string,
) {
    const stored = existsSync(file)
        ? JSON.parse(readFileSync(file, "utf8"))
        : undefined;
    if (stored) {
        if (typeof stored.dataRoot !== "string" || !isAbsolute(stored.dataRoot))
            throw Error("批注工具的原数据目录记录无效");
        if (
            !statSync(stored.dataRoot, { throwIfNoEntry: false })?.isDirectory()
        )
            throw Error("批注工具的原数据目录不可用");
        if (requested && !sameProfilePath(requested, stored.dataRoot))
            throw Error("启动参数与批注工具的原数据目录不一致");
        return stored.dataRoot;
    }
    const powershell = join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32/WindowsPowerShell/v1.0/powershell.exe",
    );
    const resolved = execFileSync(
        powershell,
        [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            join(appRoot, "resources/update-worker.ps1"),
            "-Mode",
            "ResolveProfile",
            "-ApplicationRoot",
            appRoot,
        ],
        { encoding: "utf8", windowsHide: true, timeout: 10000 },
    ).trim();
    const known: unknown = JSON.parse(resolved);
    if (known !== null && (typeof known !== "string" || !isAbsolute(known)))
        throw Error("无法确认批注工具的原数据目录");
    if (known && requested && !sameProfilePath(known, requested))
        throw Error("启动参数与已有的批注工具快捷方式或开机任务不一致");
    if (known && !statSync(known, { throwIfNoEntry: false })?.isDirectory())
        throw Error("已有的批注工具数据目录不可用");
    return known ?? (requested ? resolve(requested) : fallback);
}

export function sameProfilePath(
    a: string,
    b: string,
    windows = process.platform === "win32",
) {
    const left = resolve(a);
    const right = resolve(b);
    return windows
        ? left.toLowerCase() === right.toLowerCase()
        : left === right;
}

export function bindWindowsProfile(file: string, dataRoot: string) {
    try {
        writeFileSync(file, JSON.stringify({ dataRoot }), { flag: "wx" });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const stored = JSON.parse(readFileSync(file, "utf8"));
        if (!sameProfilePath(stored.dataRoot, dataRoot)) throw error;
    }
}
