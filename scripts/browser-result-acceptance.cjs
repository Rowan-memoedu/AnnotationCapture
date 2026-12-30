// Use the packaged extension renderer and the exact portable result module.
const {openTestBoard}=require("./acceptance-whiteboard.cjs");
const {execFileSync}=require("node:child_process");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");

async function check(browser) {
    const page=await browser.newPage();
    const origin="https://board.fixture";
    const runtime=execFileSync(process.execPath,["scripts/build-whiteboard-runtime.cjs"],{encoding:"utf8",maxBuffer:4*1024*1024});
    await page.route(origin+"/**",route=>route.request().url().endsWith(".js")?
        route.fulfill({contentType:"text/javascript",body:runtime}):
        route.fulfill({contentType:"text/html",body:'<!doctype html><meta charset=utf-8><main style="position:relative;height:640px;width:520px"></main>'}));
    await page.goto(origin+"/");
    await page.addStyleTag({content:fs.readFileSync("src/browser/edge-tools.css","utf8")});
    await page.evaluate(async()=>{
        const {recognitionFeedback}=await import('/runtime.js');
        window.reports=[];window.queued=[];window.consent=undefined;
        const header=document.createElement('header');document.body.prepend(header);
        const feedback=recognitionFeedback({header,container:document.body,local:(zh,en)=>en,
            identity:()=>({owner:'fixture',auto:!!window.consent,consent:window.consent}),
            encrypt:async record=>JSON.stringify(record), upload:async record=>{
                window.reports.push(JSON.parse(record.envelope));return {id:record.id};},
            enqueue:async record=>window.queued.push(JSON.parse(record.envelope)),
            source:'fixture', version:'fixture',reveal:()=>{}});
        window.feedbackRecord=async (screen,png)=>{
            const trace=feedback.begin({screen,png,scope:'region',format:'latex',previewVisible:true,question:'private context'},'recognize');
            await trace.read(png,async()=>({latex:'x+1',context:'private context'}));
            trace.finish({text:'x+1'},'recognized');
            await new Promise(resolve=>setTimeout(resolve,0));
        };
        await window.feedbackRecord(false,'data:image/png;base64,ink');
        await window.feedbackRecord(true,'data:image/png;base64,selected-page');
    });
    const feedbackButton=page.getByRole('button',{name:'Report recognition problem'});
    await feedbackButton.click();
    const feedbackDialog=page.getByRole('dialog',{name:'Report recognition problem'});
    await feedbackDialog.getByRole('button',{name:'Close',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>window.reports),[]);
    assert.deepEqual(await page.evaluate(()=>window.queued),[]);
    await feedbackButton.click();
    await feedbackDialog.getByRole('button',{name:'More',exact:true}).click();
    await feedbackDialog.getByRole('checkbox',{name:/Ink only/}).check();
    await feedbackDialog.getByRole('checkbox',{name:/Recognition images/}).uncheck();
    await feedbackDialog.getByRole('button',{name:'Send report'}).click();
    await feedbackDialog.getByText('Report sent').waitFor();
    const manual=await page.evaluate(()=>window.reports);
    assert.equal(manual.length,2);
    assert.deepEqual(manual.map(record=>record.payload.backgroundIncluded),[true,false]);
    assert.ok(manual.every(record=>!record.payload.input && !record.payload.reads[0].png && record.payload.output));
    assert.ok(!JSON.stringify(manual).includes('private context'));
    await feedbackDialog.getByRole('button',{name:'Close',exact:true}).click();
    await page.evaluate(async()=>{window.consent='explicit';await window.feedbackRecord(false,'data:image/png;base64,ink');});
    await page.waitForFunction(()=>window.queued.length===1);
    const automatic=await page.evaluate(()=>window.queued[0]);
    assert.equal(automatic.payload.backgroundIncluded,false);
    assert.equal(JSON.parse(automatic.payload.input).png,'data:image/png;base64,ink');
    assert.equal(automatic.payload.mode,'automatic');
    await page.evaluate(()=>{window.consent=undefined;document.querySelector('header').remove();});
    const normalization=await page.evaluate(async()=>{
        const {prepareCalculationInk}=await import('/runtime.js');
        const canvas=document.createElement('canvas');canvas.width=60;canvas.height=30;
        const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,60,30);
        ctx.fillStyle='#ff0000';ctx.fillRect(8,5,8,20);
        ctx.fillStyle='#0000ff';ctx.fillRect(38,5,8,20);
        const png=await new Promise(resolve=>canvas.toBlob(resolve));
        const prepared=await prepareCalculationInk(png,'calculatorDecimal');
        const bitmap=await createImageBitmap(prepared);
        canvas.width=bitmap.width;canvas.height=bitmap.height;ctx.drawImage(bitmap,0,0);
        const red=[...ctx.getImageData(36,45,1,1).data], blue=[...ctx.getImageData(126,45,1,1).data];
        bitmap.close();
        return {size:[canvas.width,canvas.height],red,blue,keepsColor:await prepareCalculationInk(png,'latex')===png,
            keepsPage:await prepareCalculationInk(png,'calculatorDecimal',true)===png};
    });
    assert.deepEqual(normalization,{size:[180,90],red:[76,76,76,255],blue:[29,29,29,255],keepsColor:true,keepsPage:true});
    const layouts=await page.evaluate(async()=>{
        const {prepareCalculationInk}=await import('/runtime.js');
        const canvas=document.createElement('canvas');canvas.width=500;canvas.height=220;
        const ctx=canvas.getContext('2d');
        const check=async rectangles=>{
            ctx.fillStyle='white';ctx.fillRect(0,0,500,220);ctx.fillStyle='black';
            for(const rect of rectangles) ctx.fillRect(...rect);
            const png=await new Promise(resolve=>canvas.toBlob(resolve));
            const prepared=await prepareCalculationInk(png,'calculatorDecimal');
            const bitmap=await createImageBitmap(prepared);
            const size=[bitmap.width,bitmap.height];bitmap.close();
            return {unchanged:prepared===png,size};
        };
        return [await check([[30,40,12,140],[140,50,65,120],[260,95,100,12],[400,40,30,140]]),
            await check([[30,20,20,65],[20,105,150,10],[70,135,27,65],[250,20,15,60],[230,105,150,10],[290,140,30,60]]),
            await check([[30,90,50,115],[100,10,20,30],[200,90,80,115]])];
    });
    assert.deepEqual(layouts,[{unchanged:true,size:[500,220]},{unchanged:false,size:[818,360]},{unchanged:false,size:[818,360]}]);
    const inputs=["\\frac{1}{2}","\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}","\\sqrt{3}+x^2"];
    page.on("pageerror",err=>console.error(err.message.slice(0,180)));
    const violations=[];
    page.on("console",msg=>{
        if(msg.type()==="error") console.warn(msg.text().slice(0,320));
        if(msg.text().includes("Content Security Policy")) violations.push(msg.text());
    });
    await page.evaluate(async inputs=>{
        const {resultRack,recognitionCard,recognitionRequest}=await import("/runtime.js");
        Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>window.copied=text}});
        const ticket=crypto.randomUUID(), chan=new MessageChannel(), pending=new Map();
        let id=0;
        const frame=document.createElement("iframe");
        frame.style.cssText="position:absolute;left:560px;top:10px;width:440px;height:640px;border:0";
        const live=new Promise(resolve=>chan.port1.onmessage=({data})=>{
            if(data.ready) resolve();
            if(pending.has(data.id)) {
                const {ok,no}=pending.get(data.id);pending.delete(data.id);
                if(data.failed) no(Error("typesetting failed")); else ok(data.result);
            }
        });
        frame.src="chrome-extension://gdejildelbenfhefjohighebigmnmame/whiteboard.html#"+ticket;
        frame.onload=()=>frame.contentWindow.postMessage({type:"annotation-whiteboard:v1",ticket,watch:true,edgeTools:"host"},"*",[chan.port2]);
        document.body.append(frame);
        await Promise.race([live,new Promise((_,fail)=>setTimeout(()=>fail(Error("frame did not start")),30000))]);
        const typeset=value=>new Promise((ok,no)=>{
            pending.set(++id,{ok,no});
            chan.port1.postMessage({id,command:"typeset",value});
        });
        const rack=resultRack(document.querySelector("main"));
        window.switchLocale=()=>rack.setEnglish(true);
        window.addResults=async (value,format,compute)=>{
            const result=await recognitionCard(value,format,compute,4);
            rack.pin({...result,typeset,fill:()=>window.filled=result.parts,fillPart:i=>window.filled=[result.parts[i]]});
            return result;
        };
        if(!recognitionRequest("mathAcademy").multipleFormulas || recognitionRequest("text").multipleFormulas)
            throw Error("format routing");
        await window.addResults({latex:inputs.join("\n"),formulas:inputs},"latex");
    },inputs);
    const card=page.locator(".inkResults > div").first(), rows=card.locator(".ac-result-row");
    await rows.nth(2).locator(".ac-recognition-math").waitFor({timeout:20000});
    assert.equal(await card.locator(".ac-recognition-math").count(),3);
    for (const [i,input] of inputs.entries()) {
        const row=rows.nth(i);
        const formula=row.locator(".ac-recognition-math");
        assert.equal(await formula.getAttribute("aria-label"),input);
        assert.equal(await formula.innerText(),"");
        assert.ok(await formula.evaluate(async el=>{
            const url=el.style.maskImage.match(/^url\("(.*)"\)$/)?.[1];
            const img=new Image(); img.src=url; await img.decode();
            return img.naturalWidth>0 && el.getBoundingClientRect().height>8;
        }));
        await row.locator(".ac-copy-result-part").click();
        assert.equal(await page.evaluate(()=>window.copied),input);
        await row.locator(".ac-fill-result").click();
        assert.deepEqual(await page.evaluate(()=>window.filled),[input]);
    }
    await card.locator(".ac-capture-result").click();
    assert.equal(await page.evaluate(()=>window.copied),inputs.join(", "));
    await page.evaluate(()=>window.switchLocale());
    await card.locator(":scope > .ac-fill-result").click();
    assert.deepEqual(await page.evaluate(()=>window.filled),inputs);
    assert.equal(await card.locator(".inkTool").evaluateAll(nodes=>nodes.every(n=>!n.textContent.trim()&&n.getAttribute("aria-label"))),true);
    await page.mouse.move(40,40);
    if(process.env.ANNOTATION_EVIDENCE) await page.locator("main").screenshot({path:path.join(process.env.ANNOTATION_EVIDENCE,"formulas.png")});
    const checked=await page.evaluate(async()=>{
        const partial=await window.addResults({latex:"2+3\n\\sqrt{x}",formulas:["2+3","\\sqrt{x}"],sourceFormulas:["2+3","\\sqrt{x}"],
            calculatorSupported:false,calculatorParts:["2+3",null]},"calculatorDecimal",async()=>({text:"5"}));
        const mixed=await window.addResults({latex:"Area $x^2$ <b>value</b>",detectedType:"text"},"auto");
        return {partial:partial.parts,review:partial.review,mixed:mixed.text};
    });
    assert.deepEqual(checked,{partial:["5","\\sqrt{x}"],review:true,mixed:"Area $x^2$ <b>value</b>"});
    await card.locator(".ac-recognition-math").waitFor();
    assert.equal(await card.locator("b").count(),0);
    if(process.env.ANNOTATION_EVIDENCE) await page.screenshot({path:path.join(process.env.ANNOTATION_EVIDENCE,"results.png")});
    await page.evaluate(()=>window.addResults({latex:"\\unknown{x}\n\\pi",formulas:["\\unknown{x}","\\pi"]},"latex"));
    await rows.first().locator('[title="Could not typeset this formula"]').waitFor();
    await rows.last().locator(".ac-recognition-math").waitFor();
    assert.equal(await rows.first().locator(".inkPreview").innerText(),"\\unknown{x}");
    assert.deepEqual(violations,[]);
    await page.close();
}

async function checkRepeatedFill(browser) {
    const page = await browser.newPage();
    const url = "https://www.mathacademy.com/tasks/1/topics/2/lesson";
    await page.route(url, route => route.fulfill({contentType:"text/html",body:`<!doctype html>
        <div id="step-current">A <input> B <input> C <input><button>Submit</button></div><main></main>
        <script>
        const inputs = [...document.querySelectorAll("input")];
        const submitButton = document.querySelector("button");
        window.graded = 0;
        submitButton.onclick = () => window.graded++;
        window.studentLesson = {taskId:1, topicId:2, step:{id:"current",questionWidget:{
            submitButton, answerSubmitted:false,
            getStudentAnswer() {
                const values = inputs.map(i => i.value);
                while (values.at(-1) === "") values.pop();
                return {freeResponseAnswers:values};
            }
        }}};
        </script>`}));
    await page.goto(url);
    await page.bringToFront();
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
    await worker.evaluate(async url => {
        const [tab] = await chrome.tabs.query({url});
        await chrome.scripting.executeScript({target:{tabId:tab.id},files:["check-pins.js"]});
    },url);
    const panel = page.locator("main");
    await page.waitForSelector("main[data-result], main .ac-result-row",{state:"attached"});
    assert.equal(await panel.getAttribute("data-result"), null);
    const click = async index => {
        await panel.evaluate(el => delete el.dataset.result);
        const card = panel.locator(".inkResults > div");
        await (index === undefined ? card.locator(":scope > .ac-fill-result") :
            card.locator(".ac-result-row .ac-fill-result").nth(index)).click();
        await page.waitForSelector("main[data-result]");
        return panel.getAttribute("data-result");
    };
    const values = () => page.locator("#step-current input").evaluateAll(nodes=>nodes.map(n=>n.value));
    assert.equal(await click(1), "filled-1");
    assert.deepEqual(await values(), ["", "5", ""]);
    assert.equal(await click(0), "filled-1");
    assert.deepEqual(await values(), ["7", "5", ""]);
    assert.equal(await click(), "filled-3");
    assert.deepEqual(await values(), ["7", "5", "9"]);
    await page.locator("#step-current input").first().fill("manual");
    assert.match(await click(2), /题目或原有答案已更改/);
    assert.deepEqual(await values(), ["manual", "5", "9"]);
    assert.equal(await page.evaluate(()=>window.graded), 0);

    // Keep the network offline for the ephemeral account. Only the two OCR
    // responses are fixtures. Math, targeting and write/readback are real.
    await browser.route("**/annotationcapture/api/**",route=>route.abort());
    const setup=await browser.newPage();
    await setup.goto(new URL("options.html",worker.url()).href);
    await setup.evaluate(async()=>{
        const {record}=await import("./board-store.mjs");
        await chrome.storage.local.set({whiteboardLanguage:"en"});
        await record("accounts","current",()=>({accountId:"fixture",token:crypto.randomUUID()}));
        await record("accounts","preferences.fixture",()=>({preferences:{calculatorDecimalPlaces:2}}));
    });
    await setup.close();
    await worker.evaluate(()=>{
        self.decimalRequests=[];
        self.fetch=async(path,{body})=>{
            const data=JSON.parse(body);
            if(!data.png) throw Error("Missing ink");
            const png=Uint8Array.from(atob(data.png.split(",")[1]),c=>c.charCodeAt(0));
            const view=new DataView(png.buffer);
            const width=view.getUint32(16),height=view.getUint32(20);
            if(path.endsWith("/recognize")) {
                if(data.context || data.outputFormat!=="calculator" || !data.multipleFormulas || !data.includeReadings)
                    throw Error("Ordinary recognition must use the context-free calculator route");
                self.decimalRequests.push({route:"recognize",width,height});
                return Response.json({latex:"1/3",calculatorSupported:true,formulas:["1/3"],sourceFormulas:["1/3"]});
            }
            // Pointer distances are CSS pixels. The overlay bitmap can use
            // a different raster scale. Allow up to 12px for caps and rounding.
            const dx=width-Math.round(140*self.inkScale.x);
            const dy=height-Math.round(68*self.inkScale.y);
            if(dx<39 || dy<39 || dx>52 || dy>52)
                throw Error("Unexpected padded ink dimensions "+width+"x"+height);
            if(!path.endsWith("/answer-fields") || !data.includeCalculation || !data.includeReadings || data.context.fields.length!==3)
                throw Error("Unexpected mapped submission request");
            self.decimalRequests.push({route:"answer-fields",width,height,decimals:data.decimalPlaces});
            if(self.clarifyFields) return Response.json({status:"clarify",message:"The blank assignment is ambiguous.",readings:["1/3","2/3"]});
            return Response.json({status:"ready",answers:data.context.fields.map(({id},i)=>({
                id,value:(i+1)+"/3",calculation:(i+1)+"/3"
            }))});
        };
    });
    await page.reload();
    // Math Academy analysis and other pages can retain an empty fragment
    // while Chrome omits it from the content-script MessageSender URL.
    await page.evaluate(()=>history.replaceState(history.state,"",location.pathname+location.search+"#"));
    await page.locator("[data-annotation-board]").waitFor({state:"attached"});
    await worker.evaluate(async url=>{
        const [tab]=await chrome.tabs.query({url});
        await chrome.tabs.sendMessage(tab.id,{board:"open",mode:"page"},{frameId:0});
    },url);
    const frame=page.frames().find(f=>f.url().includes("whiteboard.html"));
    await frame.locator("#board").waitFor();
    // A laid-out iframe can become visible before Chromium has updated its
    // cross-frame pointer hit-test data. Require the real overlay hit target.
    await page.waitForFunction(()=>document.elementFromPoint(220,222)?.hasAttribute("data-annotation-board"));
    await frame.waitForFunction(()=>document.elementFromPoint(220,222)?.id==="board");
    await worker.evaluate(scale=>{self.inkScale=scale;},await frame.locator("#board").evaluate(node=>{
        const rect=node.getBoundingClientRect();
        return {x:node.width/rect.width,y:node.height/rect.height};
    }));
    await page.mouse.move(220,222);
    await page.mouse.down();
    await page.mouse.move(360,290,{steps:10});
    await page.mouse.up();
    const button=async selector=>{
        for(let i=0;i<40;i++) {
            const point=await worker.evaluate(async ({url,selector})=>{
                const [tab]=await chrome.tabs.query({url});
                const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:selector=>{
                    const root=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]"));
                    const item=root.querySelector(selector);
                    if(!item?.offsetWidth) return null;
                    const box=item.getBoundingClientRect();
                    return [box.x+box.width/2,box.y+box.height/2];
                },args:[selector]});
                return result;
            },{url,selector});
            if(point) return point;
            await page.waitForTimeout(100);
        }
        const detail=await worker.evaluate(async url=>{
            const [tab]=await chrome.tabs.query({url});
            const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
                const root=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]"));
                return {status:root.querySelector("output")?.textContent,
                    inert:root.querySelector("section")?.inert,hidden:root.querySelector("section")?.hidden,
                    results:root.querySelector(".inkResults")?.textContent};
            }});
            return {...result,requests:self.decimalRequests};
        },url);
        throw Error("Missing "+selector+": "+JSON.stringify(detail));
    };
    async function recognize(primary) {
        await page.mouse.move(200,200);
        await page.mouse.move(510,4,{steps:5});
        await page.waitForTimeout(280);
        await page.mouse.move(...await button('header [aria-label="'+primary+'"]'));
        await page.waitForTimeout(240);
        const fly='.inkFlyout:not([hidden])';
        await page.mouse.move(...await button(fly+' [data-ink-action="full"]'),{steps:10});
        await page.mouse.click(...await button(fly+' [data-ink-preference="calculatorDecimal"]'));
        await page.mouse.click(...await button('.inkCapture[data-scope="full"] button.primary'));
    }
    for(const primary of ["Recognize","Submit"]) {
        await recognize(primary);
        if(primary==="Recognize") {
            await button(".inkResults .ac-capture-result");
            const cdp=await browser.newCDPSession(page);
            const {nodes}=await cdp.send("Accessibility.getFullAXTree");
            await cdp.detach();
            assert.ok(nodes.some(node=>node.name?.value==="0.33"),"pinned decimal");
            assert.deepEqual(await values(),["","",""]);
        }
    }
    await page.waitForFunction(()=>document.querySelector("input").value==="0.33",null,{timeout:6000});
    assert.deepEqual(await values(),["0.33","0.67","1"]);
    const [plain,mapped]=await worker.evaluate(()=>self.decimalRequests);
    assert.deepEqual([plain.route,mapped.route,mapped.decimals],["recognize","answer-fields",2]);
    const ratio=Math.min(3,360/mapped.height,Math.sqrt(4_000_000/(mapped.width*mapped.height)));
    assert.ok(ratio>1,"synthetic small ink exercises grayscale enlargement");
    assert.deepEqual([plain.width,plain.height],[Math.floor(mapped.width*ratio),Math.floor(mapped.height*ratio)],"same padded ink, independently enlarged for ordinary recognition");
    await page.locator("#step-current input").nth(1).fill("");
    await page.locator("#step-current input").nth(2).fill("");
    await worker.evaluate(()=>{self.clarifyFields=true;});
    await recognize("Submit");
    await button(".inkResults > div:first-child .inkResultWarning");
    const review=await worker.evaluate(async url=>{
        const [tab]=await chrome.tabs.query({url});
        const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
            const card=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]")).querySelector(".inkResults > div");
            return {rows:card.querySelectorAll(".ac-result-row").length,fill:!!card.querySelector(".ac-fill-result")};
        }});
        return result;
    },url);
    assert.deepEqual(review,{rows:2,fill:false});
    assert.deepEqual(await values(),["0.33","",""]);
    assert.deepEqual(await worker.evaluate(()=>self.decimalRequests.map(request=>request.route)),["recognize","answer-fields","answer-fields"]);
    assert.equal(await page.evaluate(()=>window.graded),0);
}

(async()=>{
    const esbuild=require(require.resolve("esbuild",{paths:[require.resolve("vite")]}));
    const probe=(await esbuild.build({entryPoints:[path.join(__dirname,"academy-pins-fixture.mjs")],
        bundle:true,format:"iife",loader:{".svg":"text"},write:false,
        plugins:[require("./browser-calculator.cjs")]})).outputFiles[0].contents;
    const {browser,dispose}=await openTestBoard({width:1040,height:680},{probe});
    try {
        await check(browser);
        await checkRepeatedFill(browser);
        console.log("PASS structured rendering, decimal actions, copy, repeated and grouped MA fills, manual edit protection and fallback");
    } finally { await dispose(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
