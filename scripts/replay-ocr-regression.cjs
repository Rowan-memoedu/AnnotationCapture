const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');

async function prepareFrame(png) {
 const {chromium}=require('./acceptance-chromium.cjs');
 const runtime=execFileSync(process.execPath,[path.join(__dirname,'build-whiteboard-runtime.cjs')],{
    encoding:'utf8',maxBuffer:4*1024*1024});
 const browser=await chromium.launch({headless:true,channel:'chrome',executablePath:process.env.ANNOTATION_TEST_BROWSER||undefined});
 try {
    const page=await browser.newPage();
    await page.route('https://ink-regression.fixture/**',route=>{
        const script=route.request().url().endsWith('.js');
        return route.fulfill({contentType:script?'text/javascript':'text/html',body:script?runtime:'<!doctype html>'});
    });
    await page.goto('https://ink-regression.fixture/');
    return await page.evaluate(async png=>{
        const {asPng,prepareCalculationInk}=await import('/runtime.js');
        return asPng(await prepareCalculationInk(png,'calculatorDecimal'));
    },png);
 } finally {await browser.close();}
}

(async()=>{
 const file=process.env.ANNOTATION_REGRESSION_FILE;assert.ok(file&&path.isAbsolute(file),'An absolute original OCR report is required');
 const original=JSON.parse(fs.readFileSync(file,'utf8'));
 const diagnostic=original.schema===1&&original.category==='recognition'&&original.event==='recognize';
 const frame=original.inputKind==='video-frame-crop';
 const request=frame?{png:'data:image/png;base64,'+fs.readFileSync(path.resolve(path.dirname(file),original.png)).toString('base64'),outputFormat:'calculator',formulaMode:'shared',multipleFormulas:true}
    :diagnostic?JSON.parse(original.payload.input):{png:'data:image/png;base64,'+fs.readFileSync(original.result.path).toString('base64'),outputFormat:original.result.outputFormat||'latex'};
 const expected=diagnostic?process.env.ANNOTATION_REGRESSION_EXPECTED:original.expected;
 assert.ok(typeof expected==='string'&&expected.length,'An independently verified expected formula is required');
 assert.ok(request.png.startsWith('data:image/png;base64,'),'The original OCR pixels are required');
 const bytes=Buffer.from(request.png.slice('data:image/png;base64,'.length),'base64');
 if(frame) request.png=await prepareFrame(request.png);
 const invite=JSON.parse(fs.readFileSync(process.env.ANNOTATION_INVITE_FILE,'utf8'));const base=process.env.ANNOTATION_SERVICE_URL||'https://124.221.144.155/annotationcapture/api';
 const login=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({inviteCode:invite.inviteCode}),signal:AbortSignal.timeout(15000)});assert.equal(login.status,200,'Regression login failed');const session=await login.json();
 const response=await fetch(base+'/recognize',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.token},body:JSON.stringify(request),signal:AbortSignal.timeout(60000)});assert.equal(response.status,200,'Regression recognition failed');const result=await response.json();
 const canonical=value=>value.replace(/\s/g,'').replace(/\\left|\\right/g,'').replace(/([_^])\{([A-Za-z0-9])\}/g,'$1$2');
 let passed=canonical(result.latex)===canonical(expected), calculated;
 if(frame) {
    const {calculateSelectedFormula}=await import('./build-inputs/calculator/calculator-engine.js');
    try {
        calculated=(await calculateSelectedFormula({expression:result.latex,exact:true,cas:true,decimalPlaces:original.decimalPlaces})).text;
    } catch { /* A failed calculation remains a failed regression. */ }
    passed=passed && calculated===original.expectedCalculation;
 }
 const record={passed,originalInputSha256:crypto.createHash('sha256').update(bytes).digest('hex'),replayedOriginalPixels:!frame,
    ...(frame?{inputKind:original.inputKind,submittedInputSha256:crypto.createHash('sha256').update(Buffer.from(request.png.split(',')[1],'base64')).digest('hex'),
        observedIncorrect:original.observedIncorrect,expectedCalculation:original.expectedCalculation,calculated}:{}),
    expected,actual:result.latex,outputFormat:request.outputFormat,model:result.model};
 const evidence=process.env.ANNOTATION_EVIDENCE||path.dirname(file);fs.mkdirSync(evidence,{recursive:true});
 fs.writeFileSync(path.join(evidence,frame?'video-frame-replay.json':'original-pixels-replay.json'),JSON.stringify(record,null,2));
 console.log(JSON.stringify({passed,originalInputSha256:record.originalInputSha256,outputFormat:record.outputFormat,model:record.model,calculated}));
 assert.ok(passed,'OCR input still fails the regression');
})().catch(error=>{console.error(String(error).replace(/AC-[A-Za-z0-9_-]+/g,'[invitation]'));process.exitCode=1;});
