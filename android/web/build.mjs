import {
    cp,
    mkdir,
    readFile,
    rename,
    unlink,
    writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { build } from "vite";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const renderer = path.join(repo, "src/renderer");
const web = path.join(repo, "android/web");
const destination = process.env.ANNOTATION_ANDROID_ASSETS;
if (!destination || !path.isAbsolute(destination))
    throw Error("Set ANNOTATION_ANDROID_ASSETS to the Android build output");
const aliases = {
    "lib/annotationIpc": "host.ts",
    "lib/ipc": "events.ts",
    "lib/store/renderStore": "settings.ts",
    "lib/translate/translate": "locale.ts",
    "lib/open_with": "open.ts",
    "annotation/screenshot": "screen.ts",
    "lib/clipboard": "clipboard.ts",
    whitespaceKey: "whitespaceKey.ts",
};
const product =
    process.env.ANNOTATION_PRODUCT_VERSION ||
    JSON.parse(await readFile(path.join(repo, "package.json"))).version;
const bundles = await build({
    configFile: false,
    root: repo,
    base: "/",
    publicDir: false,
    define: {
        "process.platform": '"android"',
        "process.env.ANNOTATION_SERVICE_URL": "undefined",
        __PRODUCT__: JSON.stringify(product),
    },
    resolve: {
        alias: Object.entries(aliases).map(([name, file]) => ({
            find: new RegExp("^(?:\\.\\.?/)+(?:.*/)?" + name + "$"),
            replacement: path.join(web, file),
        })),
    },
    build: {
        target: "chrome100",
        outDir: destination,
        emptyOutDir: false,
        rollupOptions: {
            input: {
                capture: path.join(renderer, "capture.html"),
                home: path.join(web, "home.html"),
            },
        },
    },
});
await rename(
    path.join(destination, "src/renderer/capture.html"),
    path.join(destination, "capture.html"),
);
await rename(
    path.join(destination, "android/web/home.html"),
    path.join(destination, "home.html"),
);
const generated = (Array.isArray(bundles) ? bundles : [bundles]).flatMap(
    (bundle) =>
        bundle.output
            .map((entry) => entry.fileName)
            .filter((name) => name.startsWith("assets/")),
);
const manifest = path.join(destination, "bundled-files.json");
let previous = [];
try {
    previous = JSON.parse(await readFile(manifest, "utf8"));
} catch (error) {
    if (error.code !== "ENOENT") throw error;
}
for (const file of previous) {
    if (/^assets\/[\w.-]+$/.test(file) && !generated.includes(file))
        await unlink(path.join(destination, file)).catch((error) => {
            if (error.code !== "ENOENT") throw error;
        });
}
await writeFile(manifest, JSON.stringify(generated));
execFileSync(
    process.execPath,
    ["scripts/mathjax-assets.cjs", path.join(destination, "mathjax")],
    { cwd: repo },
);
execFileSync(
    process.execPath,
    ["scripts/stage-calculator.cjs", path.join(destination, "calculator")],
    { cwd: repo },
);
await cp(
    path.join(repo, "lib/gatewayEndpoint.json"),
    path.join(destination, "gateway.json"),
);
await mkdir(path.join(destination, "licenses"), { recursive: true });
await cp(
    path.join(repo, "LICENSE"),
    path.join(destination, "licenses", "AnnotationCapture-GPL-3.0.txt"),
);
await cp(
    path.join(repo, "THIRD_PARTY_NOTICES.md"),
    path.join(destination, "licenses", "THIRD_PARTY_NOTICES.md"),
);
for (const name of ["LICENSE-fabric.txt", "LICENSE-perfect-freehand.txt"]) {
    await cp(
        path.join(repo, "docs/whiteboard/v4", name),
        path.join(destination, "licenses", name),
    );
}
const revision =
    process.env.ANNOTATION_SOURCE_SHA || process.env.GITHUB_SHA || null;
if (revision && !/^[a-f0-9]{40}$/.test(revision))
    throw Error("Invalid source commit");
await writeFile(
    path.join(destination, "product.json"),
    JSON.stringify({ version: product, source: revision }) + "\n",
);
