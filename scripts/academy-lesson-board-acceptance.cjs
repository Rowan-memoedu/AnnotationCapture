// Use a fresh browser profile and synthetic native controls. OCR is the only
// substituted service; real drawing, journal, document binding and writing run.
const assert = require("node:assert/strict");
const {openTestBoard} = require("./acceptance-whiteboard.cjs");

const origin = "https://www.mathacademy.com";
const lesson = origin + "/tasks/83/topics/55/lesson";
const fixture = `<!doctype html><style>
body{margin:0;position:relative;z-index:0} #wrap{width:1000px;margin:auto}
#header{position:fixed;top:0;left:0;width:100%;height:60px;z-index:10;background:white}
#stepsFrame{margin-top:80px} .questionWidget{width:720px;margin:auto}
#finalScreen{width:900px;margin-left:180px;margin-top:110px;min-height:900px}
#finalScreen h1,#finalScreen p{width:900px} #finalScreen-buttonBar{margin-top:540px}
button{min-height:36px} .questionWidget-choiceLetterCircle{cursor:pointer}
</style><div id="wrap"><header id="header"><button id="progressBar">Progress</button></header>
<main id="stepsFrame"><section id="step-t31">Read the instructions.</section>
<section id="step-e32">Worked example.</section><div id="questions"></div></main></div>
<section id="finalScreen" hidden><h1>Congratulations! You've completed the practice activity.</h1>
<p id="finalScreen-pointsMessage">Your progress has been recorded and is ready for the next activity.</p>
<div id="finalScreen-buttonBar"><button id="finalScreen-doneButton">Continue</button></div></section>
<script>
window.grades=0;window.progressClicks=0;window.continues=0;
document.getElementById('progressBar').onclick=()=>window.progressClicks++;
document.getElementById('finalScreen-doneButton').onclick=()=>window.continues++;
function setQuestion(id) {
    const area=document.getElementById('questions');
    area.innerHTML='<section id="step-q'+id+'"><div class="questionWidget"><p>Choose the larger number.</p>'+
        '<table class="questionWidget-choicesTable"><tr><td><div class="questionWidget-choiceLetterCircle" id="questionWidget-choiceLetterCircle-'+id+'-a">A</div></td><td>2</td></tr>'+
        '<tr><td><div class="questionWidget-choiceLetterCircle" id="questionWidget-choiceLetterCircle-'+id+'-b">B</div></td><td>5</td></tr>'+
        '<tr><td><div class="questionWidget-choiceLetterCircle" id="questionWidget-choiceLetterCircle-'+id+'-c">C</div></td><td>3</td></tr></table>'+
        '<button class="questionWidget-submitButton" disabled>Submit</button></div></section>';
    const button=area.querySelector('button');
    button.onclick=()=>window.grades++;
    for(const node of area.querySelectorAll('.questionWidget-choiceLetterCircle')) node.onclick=()=>{
        for(const choice of area.querySelectorAll('.questionWidget-choiceLetterCircle')) choice.removeAttribute('aria-checked');
        node.setAttribute('aria-checked','true');button.disabled=false;
    };
}
function setFreeQuestion(id) {
    const area=document.getElementById('questions');
    area.innerHTML='<section id="step-q'+id+'"><div class="questionWidget"><p>Write your result.</p>'+
        '<input type="text" aria-label="Answer"><button class="questionWidget-submitButton" disabled>Submit</button></div></section>';
    const input=area.querySelector('input'),button=area.querySelector('button');
    input.oninput=()=>button.disabled=!input.value;
    button.onclick=()=>window.grades++;
    window.studentLesson={taskId:83,topicId:55,step:{id:'q'+id,questionWidget:{submitButton:button,answerSubmitted:false,
        getStudentAnswer:()=>({freeResponseAnswers:input.value?[input.value]:[]})}}};
}
setQuestion(93);
</script>`;

(async()=>{
    const {browser,dispose}=await openTestBoard({width:1200,height:780});
    try {
        await browser.route("https://**/*",route=>{
            const url=route.request().url();
            if(url===lesson) return route.fulfill({contentType:"text/html",body:fixture});
            if(url===origin+"/learn") return route.fulfill({contentType:"text/html",body:'<div id="dailyGoalPoints">23/90 XP</div>'});
            return route.abort();
        });
        const worker=browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
        const setup=await browser.newPage();
        await setup.goto(new URL("options.html",worker.url()).href);
        await setup.evaluate(async()=>{
            const {record}=await import("./board-store.mjs");
            await chrome.storage.local.set({whiteboardLanguage:"en",academyFocusMode:false});
            await record("accounts","current",()=>({accountId:"fixture",token:crypto.randomUUID(),label:"Fixture"}));
            await record("accounts","preferences.fixture",()=>({preferences:{outputFormat:"text",exitAfterRecognition:false}}));
        });
        await setup.close();
        await worker.evaluate(()=>{
            self.reads=[];
            self.plainInk="5";
            self.choiceInk="b";
            self.fetch=async(url,{body}={})=>{
                const data=JSON.parse(body);
                if(url.endsWith("/recognize")) {
                    if(!data.png) throw Error("Missing ink");
                    self.reads.push({path:"recognize",ticket:data.operationId});
                    if(self.glyphReplies?.length) {
                        const reply=self.glyphReplies.shift();
                        if(reply===null) return Response.json({error:"invalid_request_or_formula"},{status:400});
                        const bytes=Uint8Array.from(atob(data.png.split(',')[1]),character=>character.charCodeAt(0));
                        const header=new DataView(bytes.buffer);
                        if(header.getUint32(16)!==512 || header.getUint32(20)!==512 || !data.multipleFormulas)
                            throw Error("Expected independent padded formula view");
                        return Response.json({latex:reply,formulas:[reply]});
                    }
                    if(!self.plainInk) return Response.json({error:"invalid_request_or_formula"},{status:400});
                    return Response.json({latex:self.plainInk,detectedType:"text"});
                }
                if(url.endsWith("/answer-fields")) {
                    const field=data.context.fields[0];
                    if(self.componentReview) {
                        if(!data.reviewPng || data.choiceReviewLayout!=="components" || !field.optionLabels.some(label=>label.includes('pq')))
                            throw Error("Expected independent glyph view and original option labels");
                        self.reads.push({path:"answer-fields",ticket:data.operationId});
                        await new Promise(resolve=>setTimeout(resolve,8000));
                        return Response.json({status:"clarify",message:"Check the letters.",readings:["p(7+\\sqrt{3pp})","p(7+\\sqrt{3pq})"]});
                    }
                    if(!data.png || field.format!=="choice" || field.optionLabels.join()!=="2,5,3" ||
                        !data.context.question.includes("Choose the larger number.") || data.context.targetIds.join()!=="s1")
                        throw Error("Missing actual choice content");
                    self.reads.push({path:"answer-fields",ticket:data.operationId});
                    return self.choiceInk?Response.json({status:"ready",answers:[{id:"s1",value:self.choiceInk}],readings:[self.choiceInk==="c"?"3":"5"]}):
                        Response.json({status:"clarify",message:"Select a single option.",...(self.choiceReadings?{readings:self.choiceReadings}:{})});
                }
                throw Error("Unexpected fixture service");
            };
        });
        const page=browser.pages()[0];
        await page.goto(lesson);
        await page.bringToFront();
        const dock=page.locator("#annotationcapture-daily-xp");
        const toggle=dock.getByRole("button",{name:"Today's XP"});
        const boardButton=dock.locator("#board");
        const clickXP=async()=>{
            await toggle.click({timeout:5000});
            await dock.locator("output").getByText("23XP",{exact:true}).waitFor({timeout:5000});
            await toggle.click();
            assert.equal(await toggle.getAttribute("aria-expanded"),"false");
        };
        const canvas=async()=>{
            for(let attempt=0;attempt<100;attempt++) {
                const frame=page.frames().find(frame=>frame.url().includes("whiteboard.html"));
                if(frame) {
                    const board=frame.locator("#board");
                    if(await board.isVisible() && await worker.evaluate(async lesson=>{
                        const [tab]=await chrome.tabs.query({url:lesson});
                        const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>!chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]")).querySelector("section").inert});
                        return result;
                    },lesson)) return board;
                }
                await page.waitForTimeout(100);
            }
            throw Error("Canvas did not open");
        };
        const open=async()=>{await boardButton.click({timeout:5000});return canvas();};
        const ink=board=>board.evaluate(node=>{
            const data=node.getContext("2d").getImageData(0,0,node.width,node.height).data;
            let red=0;
            for(let i=0;i<data.length;i+=4) if(data[i]>data[i+1]+50 && data[i+3]>60) red++;
            return red;
        });
        const draw=async (board,value="5")=>{
            const box=await board.boundingBox();
            const x=box.x+95,y=box.y+130;
            await page.waitForFunction(([x,y])=>document.elementFromPoint(x,y)?.hasAttribute("data-annotation-board"),[x,y],{timeout:5000}).catch(async error=>{
                const observed=await page.evaluate(([x,y])=>({point:[x,y],hit:document.elementFromPoint(x,y)?.outerHTML.slice(0,160),host:document.querySelector("[data-annotation-board]")?.getBoundingClientRect().toJSON()}),[x,y]);
                throw Error("Canvas pointer target not ready: "+JSON.stringify(observed),{cause:error});
            });
            const frame=await (await board.elementHandle()).ownerFrame();
            await board.evaluate(node=>{
                window.fixturePointerReady=false;
                node.addEventListener("pointermove",event=>{if(event.isTrusted) window.fixturePointerReady=true;},{once:true});
            });
            await page.mouse.move(x+2,y+2);
            await page.mouse.move(x,y);
            await frame.waitForFunction(()=>window.fixturePointerReady);
            await page.mouse.down();
            const strokes=value==="3"?[[15,0],[25,7],[25,14],[15,20],[25,26],[25,36],[15,44],[0,43]]:
                [[-25,0],[-26,21],[-10,21],[0,29],[0,37],[-13,45],[-26,40]];
            for(const [dx,dy] of strokes)
                await page.mouse.move(x+dx,y+dy,{steps:6});
            await page.mouse.up();
            for(let n=0;n<15 && !(await ink(board)>10);n++) await page.waitForTimeout(100);
            assert.ok(await ink(board)>10);
        };
        const point=async selector=>worker.evaluate(async({lesson,selector})=>{
            const [tab]=await chrome.tabs.query({url:lesson});
            const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:selector=>{
                const root=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]"));
                const el=root.querySelector(selector),rect=el?.getBoundingClientRect();
                if(!rect?.width || !rect?.height) return null;
                return selector.endsWith(" img")?[rect.x,rect.y,rect.width,rect.height]:[rect.x+rect.width/2,rect.y+rect.height/2];
            },args:[selector]});
            return result;
        },{lesson,selector});
        const action=async (selector,hover=false)=>{
            for(let i=0;i<64;i++) {
                const pos=await point(selector);
                if(pos) {
                    if(hover) await page.mouse.move(...pos);
                    else await page.mouse.click(...pos);
                    return;
                }
                await page.waitForTimeout(125);
            }
            const state=await worker.evaluate(async lesson=>{
                const [tab]=await chrome.tabs.query({url:lesson});
                const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
                    const root=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]"));
                    return [...root.querySelectorAll("dialog,output,.inkResults")].map(el=>[el.className,el.textContent.slice(-128)]);
                }});
                return result;
            },lesson);
            if(process.env.ANNOTATION_EVIDENCE) await page.screenshot({path:process.env.ANNOTATION_EVIDENCE+"/lesson-error.png"});
            throw Error("Action unavailable: "+selector+" "+JSON.stringify(state));
        };
        await clickXP();
        await toggle.focus();
        await page.keyboard.press("Enter");
        await dock.locator("output").getByText("23XP",{exact:true}).waitFor();
        await page.keyboard.press("Escape");
        await page.keyboard.press("Tab");
        assert.equal(await dock.evaluate(el=>el.shadowRoot.activeElement?.id),"board");
        await page.keyboard.press("Enter");
        let paper=await canvas();
        await clickXP();
        for(const width of [1200,640]) {
            await page.setViewportSize({width,height:780});
            await page.locator("#progressBar").click();
            await clickXP();
        }
        await page.setViewportSize({width:1200,height:780});
        await page.locator("[data-ma-column]").waitFor({state:"attached"});
        paper=await canvas();
        assert.equal(await page.evaluate(()=>window.progressClicks),2);
        await draw(paper);
        await page.reload();
        paper=await open();
        assert.ok(await ink(paper)>10,"same Lesson draft is recovered on reload");
        await page.evaluate(()=>setQuestion(94));
        await page.waitForTimeout(1800);
        paper=await canvas();
        assert.equal(await ink(paper),0,"a different question cannot recover earlier ink");
        await page.evaluate(()=>setQuestion(93));
        await page.waitForTimeout(1800);
        paper=await canvas();
        assert.ok(await ink(paper)>10,"return to the original question restores its draft");
        let box=await paper.boundingBox();
        await page.mouse.move(box.x+110,box.y+110);
        await page.mouse.move(box.x+110,box.y+4,{steps:8});
        await page.waitForTimeout(250);
        await action('header [aria-label="Recognize"]');
        async function region(format) {
            const selector='.inkCapture[data-scope=region] .inkCrop img';
            for(let n=0;n<40 && !await point(selector);n++) await page.waitForTimeout(100);
            await page.waitForTimeout(210);
            if(format) await worker.evaluate(async({lesson,format})=>{
                const [tab]=await chrome.tabs.query({url:lesson});
                await chrome.scripting.executeScript({target:{tabId:tab.id},func:format=>{
                    const root=chrome.dom.openOrClosedShadowRoot(document.querySelector('[data-annotation-board]'));
                    const select=root.querySelector('.inkCapture select[aria-label="Output format"]');
                    select.value=format;select.dispatchEvent(new Event('change',{bubbles:true}));
                },args:[format]});
            },{lesson,format});
            const preview=await point(selector);
            assert.ok(preview,"the region selection preview opened");
            const [x,y,w,h]=preview;
            assert.ok(w>20 && h<780 && y>20,"scaled preview leaves room for controls");
            await page.mouse.move(x+w-3,y+h-3);
            await page.mouse.down();
            await page.mouse.move(x+2,y+2,{steps:10});
            await page.mouse.up();
        }
        await region();
        await action('.inkResults .ac-capture-result',true);
        await action('.inkResults .inkPinActions [aria-label="Edit"]');
        await action('.inkEditor [data-ink-action="fill"]');
        await page.waitForFunction(()=>document.querySelector('[aria-checked=true]')?.id.endsWith('-b'));
        assert.equal(await page.evaluate(()=>window.grades),0);
        // The handwritten content 3 corresponds to the third option, not the
        // third letter. Direct submit uses the actual native option contents.
        await page.evaluate(()=>setQuestion(95));
        await page.waitForTimeout(1800);
        paper=await canvas();
        assert.equal(await ink(paper),0);
        await draw(paper,"3");
        box=await paper.boundingBox();
        await worker.evaluate(()=>{self.plainInk="";self.choiceInk="c";self.reads=[];});
        await page.mouse.move(box.x+100,box.y+90);
        await page.mouse.move(box.x+100,box.y+4,{steps:8});
        await page.waitForTimeout(250);
        await action('header [aria-label="Submit"]');
        await region();
        await page.waitForFunction(()=>document.querySelector('[aria-checked=true]')?.id.endsWith('-c'));
        assert.deepEqual(await worker.evaluate(()=>self.reads.map(r=>r.path)),["answer-fields"]);
        // Ordinary recognition is independent of choice matching. A later
        // submit that cannot match anything keeps the raw result visible.
        await page.evaluate(()=>setQuestion(95));
        paper=await canvas();
        assert.ok(await ink(paper)>10,"replacing controls without changing the question retains its ink");
        box=await paper.boundingBox();
        await worker.evaluate(()=>{self.reads=[];self.choiceInk="";self.plainInk="2, 3";});
        await page.mouse.move(box.x+100,box.y+90);
        await page.mouse.move(box.x+100,box.y+4,{steps:8});
        await page.waitForTimeout(250);
        await action('header [aria-label="Recognize"]');
        await region();
        for(let n=0;n<40 && (await worker.evaluate(()=>self.reads.length))<1;n++) await page.waitForTimeout(100);
        const reads=await worker.evaluate(()=>self.reads);
        assert.deepEqual(reads.map(r=>r.path),["recognize"]);
        assert.equal(await page.locator('[aria-checked=true]').count(),0);
        assert.equal(await page.evaluate(()=>window.grades),0);
        await worker.evaluate(()=>{self.reads=[];self.choiceReadings=["2","3"];});
        await page.mouse.move(box.x+100,box.y+90);
        await page.mouse.move(box.x+100,box.y+4,{steps:8});
        await page.waitForTimeout(250);
        await action('header [aria-label="Submit"]');
        await region();
        for(let n=0;n<40 && (await worker.evaluate(()=>self.reads.length))<1;n++) await page.waitForTimeout(100);
        await page.waitForTimeout(350);
        assert.deepEqual(await worker.evaluate(()=>self.reads.map(r=>r.path)),["answer-fields"]);
        const unmatched=await worker.evaluate(async lesson=>{
            const [tab]=await chrome.tabs.query({url:lesson});
            const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
                const card=chrome.dom.openOrClosedShadowRoot(document.querySelector('[data-annotation-board]')).querySelector('.inkResults > div');
                return {rows:card.querySelectorAll('.ac-result-row').length,fill:!!card.querySelector('.ac-fill-result')};
            }});
            return result;
        },lesson);
        assert.deepEqual(unmatched,{rows:2,fill:false});
        assert.equal(await page.locator('[aria-checked=true]').count(),0);
        assert.equal(await page.evaluate(()=>window.grades),0);
        await worker.evaluate(()=>{self.choiceReadings=undefined;});
        await page.evaluate(()=>{
            setQuestion(98);
            const values=['p(7+√(3pp))','p(7+√(3pq))','q(7+√(3pq))'];
            document.querySelectorAll('.questionWidget-choicesTable tr td:nth-child(2)').forEach((cell,i)=>cell.textContent=values[i]);
        });
        await page.waitForTimeout(1800);
        paper=await canvas();
        assert.equal(await ink(paper),0);
        await draw(paper);
        box=await paper.boundingBox();
        await page.mouse.move(box.x+170,box.y+130);await page.mouse.down();
        await page.mouse.move(box.x+190,box.y+167,{steps:10});await page.mouse.up();
        await worker.evaluate(()=>{self.reads=[];self.componentReview=true;});
        await page.mouse.move(box.x+100,box.y+90);
        await page.mouse.move(box.x+100,box.y+4,{steps:8});
        await page.waitForTimeout(250);
        await action('header [aria-label="Submit"]');
        await region('latex');
        for(let n=0;n<60 && (await worker.evaluate(()=>self.reads.length))<1;n++) await page.waitForTimeout(100);
        const recognitionStatus=()=>worker.evaluate(async lesson=>{
            const [tab]=await chrome.tabs.query({url:lesson});
            const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>
                chrome.dom.openOrClosedShadowRoot(document.querySelector('[data-annotation-board]'))
                    .querySelector('section > output[role="status"]').textContent});
            return result;
        },lesson);
        await page.waitForTimeout(6000);
        assert.match(await recognitionStatus(),/Recognizing|正在识别/);
        for(let n=0;n<50 && (await recognitionStatus())!=="Check the letters.";n++) await page.waitForTimeout(100);
        await page.waitForTimeout(6000);
        assert.equal(await recognitionStatus(),"Check the letters.");
        assert.deepEqual(await worker.evaluate(()=>self.reads.map(r=>r.path)),["answer-fields"]);
        const reviewed=await worker.evaluate(async lesson=>{
            const [tab]=await chrome.tabs.query({url:lesson});
            const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
                const root=chrome.dom.openOrClosedShadowRoot(document.querySelector('[data-annotation-board]'));
                const card=root.querySelector('.inkResults > div');
                return {readings:card.querySelectorAll('.ac-result-row').length,fill:!!card.querySelector('.ac-fill-result')};
            }});
            return result;
        },lesson);
        assert.deepEqual(reviewed,{readings:2,fill:false});
        assert.equal(await page.locator('[aria-checked=true]').count(),0);
        assert.equal(await page.evaluate(()=>window.grades),0);
        await worker.evaluate(()=>{self.componentReview=false;});
        for(const [id,replies,expected] of [[96,[null,'5','5'],'5'],[97,[null,'5','6'],'']]) {
            await page.evaluate(setId=>setFreeQuestion(setId),id);
            await page.waitForTimeout(1800);
            paper=await canvas();
            assert.equal(await ink(paper),0);
            await draw(paper);
            box=await paper.boundingBox();
            await worker.evaluate(replies=>{self.reads=[];self.glyphReplies=replies;},replies);
            await page.mouse.move(box.x+100,box.y+90);
            await page.mouse.move(box.x+100,box.y+4,{steps:8});
            await page.waitForTimeout(250);
            await action('header [aria-label="Submit"]');
            await region('latex');
            for(let n=0;n<60 && (await worker.evaluate(()=>self.reads.length))<3;n++) await page.waitForTimeout(100);
            assert.equal(await worker.evaluate(()=>new Set(self.reads.map(r=>r.ticket)).size),3);
            if(expected) await page.waitForFunction(expected=>document.querySelector('input[aria-label="Answer"]').value===expected,expected);
            else await page.waitForTimeout(400);
            assert.equal(await page.getByRole('textbox',{name:'Answer'}).inputValue(),expected);
            assert.equal(await page.evaluate(()=>window.grades),0);
        }
        const staleRetry=await worker.evaluate(async lesson=>{
            const [tab]=await chrome.tabs.query({url:lesson});
            const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:async()=>{
                const rpc=(action,body={})=>chrome.runtime.sendMessage({scope:'whiteboard',action,...body});
                const {result:{page}}=await rpc('context');
                const first=await rpc('begin',{page,offerFill:true});
                const latest=await rpc('begin',{page,offerFill:true});
                const rejected=await rpc('begin',{page,offerFill:true,previousTicket:first.result.ticket});
                const continued=await rpc('begin',{page,offerFill:true,previousTicket:latest.result.ticket});
                return {rejected:!!rejected.error,latestPreserved:!!continued.result?.ticket};
            }});
            return result;
        },lesson);
        assert.deepEqual(staleRetry,{rejected:true,latestPreserved:true});
        await page.evaluate(()=>{
            document.getElementById('wrap').hidden=true;
            document.getElementById('finalScreen').hidden=false;
        });
        await page.locator('[data-ma-completion]').waitFor({state:"attached"});
        const paperBounds=async()=>{
            for(let attempt=0;attempt<30;attempt++) {
                const bounds=await (await canvas()).boundingBox();
                if(bounds?.width && bounds?.height) return bounds;
                await page.waitForTimeout(100);
            }
            throw Error('Whiteboard bounds did not stabilize after reflow');
        };
        for(const width of [1200,840,600]) {
            await page.setViewportSize({width,height:780});
            await page.waitForTimeout(300);
            const paperBox=await paperBounds();
            const limit=width<760?width:paperBox.x;
            for(const selector of ["#finalScreen h1","#finalScreen p","#finalScreen-buttonBar"]) {
                const bounds=await page.locator(selector).boundingBox();
                assert.ok(bounds.x>=0 && bounds.x+bounds.width<=limit+1,`${selector} fits width ${width}`);
            }
            await page.locator("#finalScreen-doneButton").scrollIntoViewIfNeeded();
            await page.locator("#finalScreen-doneButton").click({timeout:5000});
            await clickXP();
            await page.evaluate(()=>scrollTo(0,0));
        }
        assert.equal(await page.evaluate(()=>window.continues),3);
        // The current Review bundle renders completion into a generated,
        // absolutely positioned child of the full-width course shell.
        await page.evaluate(()=>{
            document.getElementById('finalScreen').remove();
            const wrap=document.getElementById('wrap');
            wrap.hidden=false;
            wrap.style.cssText='width:100%;position:relative;min-height:1100px';
            document.getElementById('stepsFrame').hidden=true;
            const result=document.createElement('div');
            result.id='generated-review-result';
            result.style.cssText='position:absolute;left:200px;top:80px;width:800px';
            result.innerHTML=`<div style="width:800px;font-size:30px">Congratulations! You've completed the review.</div>
                <div style="width:800px">You've been awarded points for this original practice activity.</div>
                <div style="width:800px;margin-top:770px"><div role="button" style="cursor:pointer;display:inline-block">Continue</div></div>`;
            result.querySelector('[role=button]').onclick=()=>window.continues++;
            wrap.append(result);
        });
        const review=page.locator('#generated-review-result');
        await page.locator('[data-ma-completion]').waitFor({state:'attached'});
        await review.getByRole('button',{name:'THE NEXT TOPIC'}).waitFor();
        for(const width of [1200,960,600]) {
            await page.setViewportSize({width,height:780});
            await page.waitForTimeout(300);
            const paperBox=await paperBounds();
            const limit=width<760?width:paperBox.x;
            for(const selector of ['#generated-review-result','#generated-review-result > div']) {
                for(const element of await page.locator(selector).all()) {
                    const bounds=await element.boundingBox();
                    assert.ok(bounds.x>=-1 && bounds.x+bounds.width<=limit+1,`${selector} fits width ${width}: ${JSON.stringify(bounds)}`);
                }
            }
            const native=review.getByRole('button',{name:'Continue'});
            await native.scrollIntoViewIfNeeded();
            await native.click({timeout:5000});
            const next=review.getByRole('button',{name:'THE NEXT TOPIC'});
            await next.scrollIntoViewIfNeeded();
            await next.click({trial:true,timeout:5000});
            await clickXP();
            await page.evaluate(()=>scrollTo(0,0));
        }
        assert.equal(await page.evaluate(()=>window.continues),6);
        await boardButton.click();
        await clickXP();
        assert.equal(await page.locator("[data-ma-completion]").count(),0);
        assert.deepEqual(await review.evaluate(el=>[el.style.left,el.style.width]),['200px','800px']);
        console.log("PASS Lesson DOM binding, ordinary and direct filling, same-question ink restore, switch isolation, completion layout, native controls and XP pointer reachability");
    } finally {await dispose();}
})().catch(error=>{console.error(error);process.exitCode=1;});
