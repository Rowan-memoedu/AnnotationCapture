import { channelUrl, parseChannel, repository } from "./release-channel.mjs";

async function showDownloads() {
    const response = await fetch(channelUrl, { cache: "no-cache", credentials: "omit", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error("发布清单暂时不可用");
    const { version, desktop } = parseChannel(await response.json());
    const tag = desktop.tag_name;
    const prefix = "AnnotationCapture-" + tag.slice(1);
    const names = { windows: prefix + "-windows-x64.zip", mac: prefix + "-macos-arm64.zip",
        extension: prefix + "-chrome-edge-extension.zip", source: prefix + "-source.zip",
        checksums: "SHA256SUMS.txt", build: "build-info.json" };
    const assets = new Map(desktop.assets.map(a => [a.name, a.browser_download_url]));
    for (const link of document.querySelectorAll("[data-file]")) {
        const key = link.dataset.file;
        const url = key === "release" ? "https://github.com/" + repository + "/releases/tag/" + tag : assets.get(names[key]);
        if (url) {
            link.href = url;
            link.hidden = false;
        }
    }
    document.querySelector("[data-product]").textContent = "产品版本 " + version;
    document.querySelector("#files-title").textContent = tag + " 桌面发行文件";
}
showDownloads().catch(() => { /* The HTML links still open the public Releases list. */ });
