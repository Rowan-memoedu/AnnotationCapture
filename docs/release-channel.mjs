export const repository = "Rowan-memoedu/AnnotationCapture";
export const channelBase = "https://raw.githubusercontent.com/" + repository + "/release-channel";
export const channelUrl = channelBase + "/current.json";

export function parseChannel(value) {
    if (!value || value.schema !== 1 || !/^\d+\.\d+\.\d+$/.test(value.version) ||
        !/^[a-f0-9]{40}$/.test(value.source) || !value.desktop) throw Error("发布清单无效");
    const desktop = value.desktop;
    if (!/^v\d+\.\d+\.\d+$/.test(desktop.tag_name) || desktop.draft !== false ||
        !Array.isArray(desktop.assets)) throw Error("桌面发行记录无效");
    const base = "https://github.com/" + repository + "/releases/download/" + desktop.tag_name + "/";
    const names = new Set();
    for (const a of desktop.assets) {
        if (!a || !/^[\w.-]+$/.test(a.name) || a.browser_download_url !== base + a.name ||
            !/^sha256:[a-f0-9]{64}$/.test(a.digest) || !Number.isSafeInteger(a.size) ||
            a.size <= 0 || a.size >= 1024 ** 3 || names.has(a.name)) throw Error("发行文件无效");
        names.add(a.name);
    }
    for (const name of ["AnnotationCapture-" + desktop.tag_name.slice(1) + "-windows-x64.zip",
        "AnnotationCapture-" + desktop.tag_name.slice(1) + "-source.zip", "SHA256SUMS.txt", "build-info.json"]) {
        if (!names.has(name)) throw Error("发行文件不完整");
    }
    return value;
}
