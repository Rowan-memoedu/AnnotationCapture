// Run the product's choice-ink preprocessing against original synthetic PNGs.
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const {chromium}=require("./acceptance-chromium.cjs");

(async()=>{
    const input=path.resolve(process.argv[2]),output=path.resolve(process.argv[3]);
    assert.notEqual(path.dirname(input),output,"Use a separate derived output folder");
    const rows=JSON.parse(fs.readFileSync(input,"utf8"));
    const {normalizeChoiceInk,prepareChoiceInk,choiceNeedsComponentReview,prepareComponentReview}=await import("../src/browser/choice-ink.js");
    const browser=await chromium.launch({headless:true,executablePath:process.env.ANNOTATION_TEST_BROWSER||undefined});
    try {
        const page=await browser.newPage();
        await page.setContent("<!doctype html><title>Isolated choice ink preprocessing</title>");
        await page.addScriptTag({content:`${normalizeChoiceInk.toString()}\n${prepareChoiceInk.toString()}\n${prepareComponentReview.toString()}\nglobalThis.prepareChoiceInk=prepareChoiceInk;globalThis.prepareComponentReview=prepareComponentReview;`});
        fs.mkdirSync(output,{recursive:true});
        const files=new Map();
        for(const row of rows) {
            const componentReview=choiceNeedsComponentReview(row.labels);
            const key=`${row.file}:${componentReview}`;
            if(files.has(key)) continue;
            assert.equal(path.basename(row.file),row.file);
            const original=fs.readFileSync(path.join(path.dirname(input),row.file));
            fs.writeFileSync(path.join(output,row.file),original);
            const png=`data:image/png;base64,${original.toString("base64")}`;
            const prepared=await page.evaluate(png=>globalThis.prepareChoiceInk(png),png);
            if(componentReview) {
                const view=await page.evaluate(png=>globalThis.prepareComponentReview(png),png);
                if(view) {prepared.reviewPng=view;prepared.reviewLayout="components";}
            }
            const derived={};
            if(prepared.reviewPng) {
                derived.primaryFile="primary-"+row.file;
                derived.reviewFile=(prepared.reviewLayout?"component-review-":"review-")+row.file;
                if(prepared.reviewLayout) derived.reviewLayout=prepared.reviewLayout;
                fs.writeFileSync(path.join(output,derived.primaryFile),Buffer.from(prepared.png.split(",")[1],"base64"));
                fs.writeFileSync(path.join(output,derived.reviewFile),Buffer.from(prepared.reviewPng.split(",")[1],"base64"));
            }
            files.set(key,derived);
        }
        const prepared=rows.map(row=>({...row,...files.get(`${row.file}:${choiceNeedsComponentReview(row.labels)}`)}));
        fs.writeFileSync(path.join(output,"cases.json"),JSON.stringify(prepared,null,2)+"\n");
        console.log(JSON.stringify({cases:prepared.length,images:new Set(rows.map(row=>row.file)).size,reviewViews:[...files.values()].filter(file=>file.reviewFile).length}));
    } finally {await browser.close();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
