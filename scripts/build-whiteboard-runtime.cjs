// Public, browser-only parts shared with the embedded site. No extension or
// Electron dependencies. The site pins this output to the editor's source SHA.
const path = require("node:path");
const esbuild = require(require.resolve("esbuild", { paths: [require.resolve("vite")] }));
const {outputFiles} = esbuild.buildSync({
    stdin: {
        contents: ["anchors","journal","edge-tools","area","tool-strip"].map(
            name=>'export * from "./src/browser/'+name+'.js";'
        ).join("\n")+'\nexport {mathAcademyRecognitionParts} from "./src/main/mathAcademy.ts";'+
          '\nexport * from "./browser/board-language.mjs";',
        resolveDir: path.resolve(__dirname, ".."),
    },
    loader: {".svg":"text"},
    platform:"browser", bundle:true, format:"esm", target:"es2022", charset:"utf8",
    legalComments:"inline", write:false,
});
process.stdout.write(outputFiles[0].text);
