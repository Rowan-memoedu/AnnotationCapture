const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const esbuild = require(require.resolve("esbuild", {paths: [require.resolve("vite")]}));
const root = path.resolve(__dirname, "..");
const out = path.join(require("./artifacts.cjs"), "browser");
const source = file => path.join(root, file);
const read = file => fs.readFileSync(source(file), "utf8");
for (const [file, digest] of Object.entries(require("./calculator-source.json").files)) {
    const hash = require("node:crypto").createHash("sha256").update(fs.readFileSync(source("scripts/build-inputs/calculator/"+file))).digest("hex");
    if(hash!==digest) throw Error("Mismatched calculator input: "+file);
}

// Stage only versioned files. The installed copy is never an input.
fs.mkdirSync(out, {recursive: true});
if (fs.realpathSync(out).toLowerCase() !== out.toLowerCase()) throw Error("Invalid browser output");
const browserSources=execFileSync("git", ["ls-files", "--cached", "-z", "--", "browser"],
    {cwd:root, encoding:"utf8"}).split("\0").filter(Boolean);
for (const file of browserSources) {
    if (!/^browser\/[a-z0-9./-]+\.(?:m?js|json|html|css|svg|png)$/i.test(file) || fs.lstatSync(source(file)).isSymbolicLink())
        throw Error("Unexpected extension resource: " + file);
    const target = path.join(out, file.slice(8));
    fs.mkdirSync(path.dirname(target), {recursive:true});
    fs.copyFileSync(source(file), target);
}
const bundle = (entry, target, extra = {}) => esbuild.build({
    entryPoints: [source(entry)], outfile: path.join(out, target),
    bundle: true, format: "iife", target: "chrome106", minify: true,
    charset: "utf8", legalComments: "eof", loader: {".svg":"text"}, ...extra,
});
async function stage() {
await bundle("src/browser/personal-recognition.js", "personal-recognition.js", {format:"esm",platform:"browser"});
await bundle("src/browser/diagnostic-encryption.js", "diagnostic-encryption.js", {format:"esm",platform:"browser"});
await bundle("src/browser/personal-options.js", "personal-options.js", {format:"esm",platform:"browser"});
fs.copyFileSync(require.resolve("tom-select/dist/css/tom-select.default.css"),path.join(out,"tom-select.css"));
await bundle("src/renderer/annotation/whiteboardEditor.ts", "editor.js");
await bundle("src/browser/host.js", "host.js", {
    loader: {".css":"text", ".svg":"text"},
    plugins: [require("./browser-calculator.cjs")],
});
require("./mathjax-assets.cjs")(path.join(out, "mathjax"));
const html = read("src/renderer/whiteboard.html")
    .replace("</head>", '<link rel="stylesheet" href="editor.css">\n</head>')
    .replace('./annotation/whiteboardEditor.ts','./editor.js');
fs.writeFileSync(path.join(out, "whiteboard.html"), html);
const notice = ["@webext-core/isolated-element", "perfect-freehand", "@noble/hashes", "ai", "@ai-sdk/openai",
    "@ai-sdk/google", "@ai-sdk/anthropic", "@ai-sdk/openai-compatible", "tom-select"].map(name =>
    name + "\n" + read("node_modules/" + name + "/LICENSE"));
notice.push(read("scripts/build-inputs/calculator/vendor/calculator/LICENSES.txt"));
notice.push("jose 6.3.1\n" + read("node_modules/jose/LICENSE.md"));
fs.writeFileSync(path.join(out, "THIRD_PARTY_NOTICES.txt"), notice.join("\n\n"));
for(const file of browserSources) {
    if(!fs.readFileSync(source(file)).equals(fs.readFileSync(path.join(out,file.slice(8)))))
        throw Error("Build changed a tracked extension source file: "+file);
}
console.log("Browser extension", JSON.parse(read("browser/manifest.json")).version, out);
}
stage().catch(error => {console.error(error); process.exitCode = 1;});
