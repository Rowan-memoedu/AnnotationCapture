import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
const root = fileURLToPath(new URL("../../", import.meta.url));
const parent = process.argv[2];
if (!parent || !path.isAbsolute(parent))
    throw Error("Pass the Android extension build output directory");
const desktop = JSON.parse(
    await readFile(path.join(root, "browser/math-academy/manifest.json")),
);
const version =
    process.env.ANNOTATION_PRODUCT_VERSION ||
    JSON.parse(await readFile(path.join(root, "package.json"))).version;
for (const platform of ["chromium", "firefox"]) {
    const dir = path.join(parent, platform);
    await mkdir(dir, { recursive: true });
    await build({
        configFile: false,
        root,
        publicDir: false,
        build: {
            target: "es2022",
            emptyOutDir: false,
            outDir: dir,
            lib: {
                entry: path.join(root, "android/extension/background.mjs"),
                name: "AcademyMobile",
                formats: ["iife"],
                fileName: () => "background.js",
            },
        },
    });
    for (const file of ["popup.html", "popup.js"])
        await cp(
            path.join(root, "android/extension", file),
            path.join(dir, file),
        );
    const manifest = {
        manifest_version: 3,
        name: desktop.name + "（安卓）",
        version,
        description: desktop.description,
        permissions: ["scripting", "activeTab", "storage"],
        host_permissions: desktop.host_permissions,
        action: { default_popup: "popup.html" },
        content_security_policy: {
            extension_pages:
                "script-src 'self'; object-src 'none'; connect-src ws://127.0.0.1:43781",
        },
        ...(platform === "chromium"
            ? {
                  key: desktop.key,
                  background: { service_worker: "background.js" },
              }
            : {
                  background: { scripts: ["background.js"] },
                  browser_specific_settings: {
                      gecko: {
                          id: "android-annotationcapture@memoedu.org",
                          strict_min_version: "128.0",
                      },
                      gecko_android: { strict_min_version: "128.0" },
                  },
              }),
    };
    await writeFile(
        path.join(dir, "manifest.json"),
        JSON.stringify(manifest, null, 2) + "\n",
    );
    await cp(path.join(root, "LICENSE"), path.join(dir, "LICENSE"));
}
