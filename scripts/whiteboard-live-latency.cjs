// Opt-in live whiteboard timings. Only synthetic strokes may be supplied.
// Actual extension and OCR, intercepted lesson page, no grading or real course.
const fs=require("node:fs");
const assert=require("node:assert/strict");
const {openTestBoard}=require("./acceptance-whiteboard.cjs");

async function trial(browser,worker,sample,i) {
    const {ink,expected,mode="page",intent="Recognize",scope="region",format="latex",performanceGroup="ordinary"}=sample;
    const url="https://www.mathacademy.com/tasks/1/topics/"+(100+i)+"/lesson";
    const page=await browser.newPage();
    try {
        await page.route("https://www.mathacademy.com/**",route=>route.request().url()===url?
            route.fulfill({contentType:"text/html",body:`<!doctype html>
            <div id="step-current">Answer <input><button>Submit</button></div><main></main>
            <script>
            const submitButton=document.querySelector("button");
            window.graded=0;
            submitButton.onclick=()=>window.graded++;
            window.studentLesson={taskId:1,topicId:${100+i},step:{id:"current",questionWidget:{
                submitButton,answerSubmitted:false,getStudentAnswer() {
                    const value=document.querySelector("input").value;
                    return {freeResponseAnswers:value?[value]:[]};
                }
            }}};
            </script>`}):route.abort());
        await page.goto(url);
        await page.bringToFront();
        await page.locator("[data-annotation-board]").waitFor({state:"attached",timeout:5000});
        await worker.evaluate(async({url,mode})=>{
            const [tab]=await chrome.tabs.query({url});
            await chrome.tabs.sendMessage(tab.id,{board:"open",mode},{frameId:0});
        },{url,mode});
        const canvas=page.frames().find(f=>f.url().includes("whiteboard.html")).locator("#board");
        await canvas.waitFor({timeout:5000});
        const box=await canvas.boundingBox();
        const xs=ink.flat().map(p=>p[0]),ys=ink.flat().map(p=>p[1]);
        const left=Math.min(...xs),top=Math.min(...ys);
        const width=Math.max(...xs)-left,height=Math.max(...ys)-top;
        assert.ok(width<box.width-160 && height<box.height-240);
        await page.waitForTimeout(200);
        for(const stroke of ink) {
            for(const [j,[x,y]] of stroke.entries()) {
                await page.mouse.move(box.x+96+x-left,box.y+136+y-top);
                if(!j) await page.mouse.down();
            }
            await page.mouse.up();
        }
        const lookup=(selector,watch=false)=>worker.evaluate(async({url,selector,watch,format,expectReview})=>{
            const [tab]=await chrome.tabs.query({url});
            const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:({selector,watch,format,expectReview})=>{
                const root=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]"));
                const node=root.querySelector(selector);
                if(!node?.offsetWidth) return null;
                const b=node.getBoundingClientRect();
                if(watch) {
                    // Per-action choices only. Never change saved defaults.
                    const select=root.querySelector(".inkCapture select");
                    select.value=format;
                    select.dispatchEvent(new Event("change",{bubbles:true}));
                    root.querySelector(".inkCapture input[type=checkbox]").checked=false;
                    const trigger=root.querySelector(".inkCapture").dataset.scope==="full"?"click":"pointerup";
                    root.addEventListener(trigger,()=>{
                        const t=performance.now();
                        const check=()=>{
                            const status=root.querySelector("section > output")?.textContent||"";
                            const parts=[...root.querySelectorAll(".inkResults .inkPreview")].flatMap(preview=>{
                                const math=[...preview.querySelectorAll(".ac-recognition-math")].map(e=>e.getAttribute("aria-label"));
                                return math.length?math:format.startsWith("calculator")?[preview.textContent.trim()].filter(Boolean):[];
                            });
                            const fill=document.querySelector("input").value;
                            const reviewed=expectReview && parts.length>1 && !parts.some(value=>/Typesetting…|正在排版公式/.test(value)) && !fill &&
                                !!root.querySelector(".inkResults .inkResultWarning") && !root.querySelector(".inkResults .ac-fill-result");
                            if(reviewed || parts.length && !expectReview && (watch==="Recognize" || (fill && /verified/i.test(status)))) {
                                requestAnimationFrame(()=>{globalThis.whiteboardTiming={start:performance.timeOrigin+t,
                                    ms:Math.round(performance.now()-t),parts,fill,status,reviewed};});
                            } else if(performance.now()-t<31000) requestAnimationFrame(check);
                        };
                        requestAnimationFrame(check);
                    },{once:true,capture:true});
                }
                return [b.x,b.y,b.width,b.height];
            },args:[{selector,watch,format,expectReview}]});
            return result;
        },{url,selector,watch,format,expectReview:expected===null});
        async function point(selector,watch) {
            for(let j=0;j<60;j++) {
                const b=await lookup(selector,watch);
                if(b) return b;
                await page.waitForTimeout(70);
            }
            throw Error("Control missing: "+selector);
        }
        const center=([x,y,w,h])=>[x+w/2,y+h/2];
        await page.mouse.move(box.x+170,box.y+110);
        await page.mouse.move(box.x+180,box.y+4,{steps:6});
        await page.waitForTimeout(260);
        const primary=center(await point('header [aria-label="'+intent+'"]'));
        if(scope==="full") {
            await page.mouse.move(...primary);
            await page.waitForTimeout(240);
            await page.mouse.click(...center(await point('.inkFlyout:not([hidden]) [data-ink-action="full"]')));
            await page.mouse.click(...center(await point('.inkCapture button.primary',intent)));
        } else {
            await page.mouse.click(...primary);
            const selector='.inkCapture[data-scope=region] .inkCrop img';
            await point(selector);
            await page.waitForTimeout(220);
            const [x,y,w,h]=await point(selector,intent);
            const pos=(a,b)=>[x+w*a/box.width,y+h*b/box.height];
            await page.mouse.move(...pos(72,112));
            await page.mouse.down();
            await page.mouse.move(...pos(120+width,160+height),{steps:7});
            await page.mouse.up();
        }
        const timing=await worker.evaluate(async url=>{
            const [tab]=await chrome.tabs.query({url});
            const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:async()=>{
                const root=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]"));
                for(let j=0;j<320;j++) {
                    if(globalThis.whiteboardTiming) return globalThis.whiteboardTiming;
                    await new Promise(r=>setTimeout(r,96));
                }
                return {error:"No rendered result or verified fill",status:root.querySelector("section > output")?.textContent,
                    results:root.querySelector(".inkResults")?.textContent,fill:document.querySelector("input").value};
            }});
            return result;
        },url);
        assert.equal(await page.evaluate(()=>window.graded),0);
        const normalize=s=>s.replace(/\s+/g,"").replace(/\^\{(\d)\}/g,"^$1");
        const entries=expected===null?[]:expected.split("\n");
        const correct=expected===null?timing.reviewed===true:timing.parts?.length===entries.length &&
            timing.parts.every((value,n)=>typeof value==="string" && normalize(value)===normalize(entries[n])) &&
            (intent!=="Submit" || normalize(timing.fill)===normalize(expected));
        const calls=await worker.evaluate(()=>self.ocrTimings.splice(0));
        const spans=calls.map(c=>({startMs:Math.round(c.start-timing.start),headersMs:Math.round(c.headers-timing.start),
            receivedMs:Math.round(c.end-timing.start),upstreamMs:c.upstreamMs}));
        delete timing.start;
        return {index:i,mode,scope,intent,format,performanceGroup,...timing,spans,correct:!!correct};
    } finally {await page.close();}
}

async function main() {
    const route=process.argv[2];
    assert.ok(["--personal","--managed"].includes(route),"Choose --personal or --managed");
    const samples=JSON.parse(fs.readFileSync(process.argv[3],"utf8"));
    assert.ok(Array.isArray(samples) && samples.length && samples.length<=60);
    for (const sample of samples) {
        assert.ok(sample.expected===null || typeof sample.expected==="string");
        assert.ok(["ordinary","highRiskFraction"].includes(sample.performanceGroup??"ordinary"));
        if (sample.performanceGroup==="highRiskFraction") {
            assert.ok(["calculatorDecimal","calculatorCas"].includes(sample.format) && (sample.intent??"Recognize")==="Recognize",
                "High-risk fractional calculation requires a calculator recognition fixture");
        }
    }
    const personal=route==="--personal";
    const gatewayFixture=process.env.ANNOTATION_TEST_GATEWAY;
    assert.ok(!gatewayFixture || !personal,"A local gateway fixture is only supported by managed recognition");
    const {browser,dispose}=await openTestBoard({width:1440,height:890},
        {fixtureHosts:personal?["https://api.deepseek.com/*"]:[],gatewayFixture});
    let setup;
    try {
        const worker=browser.serviceWorkers()[0]||await browser.waitForEvent("serviceworker");
        await worker.evaluate(()=>{
            const send=self.fetch.bind(self);
            self.ocrTimings=[];
            self.fetch=async(input,init)=>{
                const url=typeof input==="string"?input:input.url;
                if(!/\/(?:recognize|answer-fields|chat\/completions)$/.test(url)) return send(input,init);
                const row={start:performance.timeOrigin+performance.now()};
                self.ocrTimings.push(row);
                const response=await send(input,init);
                row.headers=performance.timeOrigin+performance.now();
                response.clone().json().then(data=>{
                    row.end=performance.timeOrigin+performance.now();
                    row.upstreamMs=data.upstreamMs;
                }).catch(()=>{});
                return response;
            };
        });
        setup=await browser.newPage();
        await setup.goto(new URL("options.html",worker.url()).href);
        await setup.evaluate(()=>chrome.storage.local.set({whiteboardLanguage:"en"}));
        if(personal) {
            assert.ok(process.env.DEEPSEEK_API_KEY,"DEEPSEEK_API_KEY required");
            await setup.evaluate(async apiKey=>{
                const {savePersonal}=await import("./board-provider-vault.mjs");
                await savePersonal({provider:"deepseek",model:"deepseek-flash",mode:"personal",website:true,apiKey});
            },process.env.DEEPSEEK_API_KEY);
        } else {
            const {inviteCode}=JSON.parse(fs.readFileSync(process.env.ANNOTATION_INVITE_FILE,"utf8"));
            await setup.evaluate(async inviteCode=>{
                const {authorize}=await import("./board-account.mjs");
                await authorize({inviteCode,source:"invite"},true);
            },inviteCode);
        }
        const results=[];
        let last=0;
        for(const [i,sample] of samples.entries()) {
            if(!personal) await new Promise(r=>setTimeout(r,Math.max(0,last+5600-Date.now())));
            last=Date.now();
            const result=await trial(browser,worker,sample,i);
            console.log(JSON.stringify(result));
            results.push(result);
        }
        for (const performanceGroup of new Set(results.map(r=>r.performanceGroup))) {
            const group=results.filter(r=>r.performanceGroup===performanceGroup);
            const times=group.map(r=>r.ms??Infinity).sort((a,b)=>a-b);
            const quantile=p=>times[Math.ceil(times.length*p)-1];
            const targetMs=performanceGroup==="highRiskFraction"?3000:1000;
            console.log(JSON.stringify({route,performanceGroup,targetMs,total:times.length,p50:quantile(.5),p95:quantile(.95),max:times.at(-1),
                subsecond:group.filter(r=>r.correct && r.ms<1000).length,correct:group.filter(r=>r.correct).length}));
            if(!group.every(r=>r.correct) || quantile(.95)>=targetMs) process.exitCode=1;
        }
    } finally {
        try {
            if(!personal && setup) await setup.evaluate(async()=>{
                const {signOut}=await import("./board-account.mjs");
                await signOut();
            });
        } finally {await dispose();}
    }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
