// Public, browser-only parts shared with the embedded site. No extension or
// Electron dependencies. The site pins this output to the editor's source SHA.
const path = require("node:path");
const esbuild = require(require.resolve("esbuild", { paths: [require.resolve("vite")] }));
const fs = require("node:fs");
const root = path.resolve(__dirname, "..");
const edges = fs.readFileSync(path.join(root,"src/browser/edge-tools.css"),"utf8")
    .replaceAll("\r\n","\n")
    .replace(/(\bfont:\s*(?:\d{3}\s+)?)(\d+)px(?=\/)/g,(_,prefix,px)=>prefix+(Number(px)/16)+"rem");

async function build() {
    const {outputFiles,metafile} = await esbuild.build({
        absWorkingDir:root, metafile:true,
        stdin: {
            contents: ["anchors","journal","edge-tools","area","tool-strip","academy-interaction"].map(
                name=>'export * from "./src/browser/'+name+'.js";'
            ).join("\n")+'\nexport {mathAcademyRecognitionParts} from "./src/main/mathAcademy.ts";'+
              '\nexport * from "./browser/board-language.mjs";',
            resolveDir: path.resolve(__dirname, ".."),
        },
        plugins:[{name:"portable-icons",setup(api) {
            api.onLoad({filter:/\.svg$/},args=>({
                contents:fs.readFileSync(args.path,"utf8").replaceAll("\r\n","\n"),loader:"text",
            }));
        }}],
        loader: {".svg":"text"},
        platform:"browser", bundle:true, format:"esm", target:"es2022", charset:"utf8",
        legalComments:"inline", write:false,
    });
    const code=outputFiles[0].text.replaceAll("\r\n","\n");
    const [option,site]=process.argv.slice(2);
    if(!option) return process.stdout.write(code);
    if(option==="--edges") return process.stdout.write(edges);
    if(option==="--inputs") return process.stdout.write(JSON.stringify([
        ...Object.keys(metafile.inputs).filter(file=>file!=="<stdin>" && !file.includes("node_modules/")).map(file=>file.split("?")[0]),
        "src/browser/edge-tools.css","scripts/build-whiteboard-runtime.cjs","pnpm-lock.yaml",
    ].sort()));
    if(option!=="--check-site" || !site) throw Error("Expected --check-site <published directory>");
    const read=name=>fs.readFileSync(path.join(site,name),"utf8").replaceAll("\r\n","\n");
    const actual=read("whiteboard-runtime.js").replace(/^\/\/ Corresponding GPLv3 source: [^\n]+\n/,"");
    if(actual!==code || read("whiteboard-edges.css")!==edges)
        throw Error("Shared whiteboard differs from the site. Publish the paired site build before promoting the extension.");
    console.log("PASS identical published board runtime and styles");
}
build().catch(error=>{console.error(error);process.exitCode=1;});
