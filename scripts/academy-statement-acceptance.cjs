// Original synthetic statement questions. The actual extension handles all
// drawing, geometry, question identity and writes; no provider is needed.
const assert=require("node:assert/strict");
const {openTestBoard}=require("./acceptance-whiteboard.cjs");

const origin="https://www.mathacademy.com";
const lesson=origin+"/tasks/83/topics/55/lesson";
const fixture=`<!doctype html><style>
body{margin:0;font:18px sans-serif}#wrap{max-width:1000px;margin:auto}
#header{height:60px}#stepsFrame{margin-top:55px}.questionWidget{max-width:720px;margin:auto}
.statement{height:27px;line-height:27px}.statement td{padding:0 6px}
.questionWidget-choiceLetterCircle{cursor:pointer;width:30px;text-align:center}button{min-height:36px}
ol{padding-left:38px}p{margin:12px 0}
</style><div id="wrap"><header id="header"><button id="progressBar">Progress</button></header>
<main id="stepsFrame"><div id="questions"></div></main></div><script>
window.grades=0;
function setQuestion(id,kind='table',duplicate=false,append=false) {
    const area=document.getElementById('questions');
    const words=['A hexagon has six sides.','A square has three sides.','A triangle has three sides.'];
    let rows;
    if(['table','bare','parenthesized'].includes(kind)) {
        const markers=kind==='bare'?['I','II','III']:kind==='parenthesized'?['(1)','(2)','(3)']:['I.','II.','III.'];
        rows='<table>'+words.map((word,index)=>'<tr class="statement"><td>'+markers[index]+'</td><td>'+word+'</td></tr>').join('')+'</table>';
    }
    else if(kind==='list') rows='<ol>'+words.map(word=>'<li class="statement">'+word+'</li>').join('')+'</ol>';
    else rows='<div>'+words.map((word,index)=>'<span class="statement" style="display:inline-block">'+(kind==='named'?['Statement I','Statement II','Statement III'][index]:['I.','II.','III.'][index])+' '+word+'</span>').join('<br>')+'</div>';
    const labels=['list','parenthesized'].includes(kind)?['1 only','2 only','1 and 3 only','All']:['I only','II only','I and III only','All'];
    if(duplicate) labels[3]=labels[2];
    const html='<section id="step-q'+id+'"><div class="questionWidget"><p>Which statements hold?</p>'+rows+
        '<table class="questionWidget-choicesTable">'+labels.map((label,index)=>'<tr><td><div class="questionWidget-choiceLetterCircle" id="questionWidget-choiceLetterCircle-'+id+'-'+String.fromCharCode(97+index)+'">'+String.fromCharCode(65+index)+'</div></td><td>'+label+'</td></tr>').join('')+'</table>'+
        '<button class="questionWidget-submitButton" disabled>Submit</button></div></section>';
    if(append) {
        const previous=area.lastElementChild.querySelector('button');previous.textContent='Correct';previous.disabled=true;
        area.insertAdjacentHTML('beforeend',html);
    } else area.innerHTML=html;
    const current=area.lastElementChild,button=current.querySelector('button');
    window.selected='';
    button.onclick=()=>window.grades++;
    for(const node of current.querySelectorAll('.questionWidget-choiceLetterCircle')) node.onclick=()=>{
        for(const choice of current.querySelectorAll('.questionWidget-choiceLetterCircle')) choice.removeAttribute('aria-checked');
        node.setAttribute('aria-checked','true');window.selected=node.id.at(-1);button.disabled=false;
    };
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
        const worker=browser.serviceWorkers()[0]??await browser.waitForEvent("serviceworker");
        const settings=await browser.newPage();
        await settings.goto(new URL("options.html",worker.url()).href);
        await settings.evaluate(async()=>{
            const {record}=await import("./board-store.mjs");
            await chrome.storage.local.set({whiteboardLanguage:"en",academyFocusMode:false});
            await record("accounts","current",()=>({accountId:"fixture",token:crypto.randomUUID()}));
            await record("accounts","preferences.fixture",()=>({preferences:{outputFormat:"text",exitAfterRecognition:false,overwriteWebAnswers:false}}));
        });
        await worker.evaluate(()=>{
            self.requests=0;
            self.fetch=async url=>{
                if(/\/(recognize|answer-fields)$/.test(url)) {self.requests++;throw Error("A statement check must never reach OCR");}
                return Response.json({error:"fixture"},{status:404});
            };
        });
        const page=browser.pages()[0];
        await page.goto(lesson);
        await page.bringToFront();
        async function inspect(selector) {
            return worker.evaluate(async({url,selector})=>{
                const [tab]=await chrome.tabs.query({url});
                const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:selector=>{
                    const root=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]"));
                    const item=root?.querySelector(selector),box=item?.getBoundingClientRect();
                    if(!box?.width || !box.height || item.hidden) return null;
                    return {x:box.x+box.width/2,y:box.y+box.height/2,text:item.textContent,inert:root.querySelector("section").inert};
                },args:[selector]});
                return result;
            },{url:page.url(),selector});
        }
        async function visible(selector) {
            for(let i=0;i<100;i++) {
                const item=await inspect(selector).catch(()=>null);
                if(item&&!item.inert) return item;
                await page.waitForTimeout(100);
            }
            throw Error("Missing visible "+selector);
        }
        await page.locator("[data-annotation-board]").waitFor({state:"attached"});
        assert.equal(await worker.evaluate(async url=>{
            const [tab]=await chrome.tabs.query({url});
            return chrome.tabs.sendMessage(tab.id,{board:"open",mode:"page"},{frameId:0});
        },lesson),true);
        async function canvas() {
            await visible("iframe.page");
            return page.frames().find(frame=>frame.url().includes("whiteboard.html")).locator("#board");
        }
        async function ink() {
            return (await canvas()).evaluate(node=>{
                const data=node.getContext("2d").getImageData(0,0,node.width,node.height).data;
                let red=0;
                for(let i=0;i<data.length;i+=4) if(data[i]>data[i+1]+50&&data[i+3]>60) red++;
                return red;
            });
        }
        async function stroke(points) {
            const board=await canvas(),frame=await (await board.elementHandle()).ownerFrame();
            const before=await ink();
            const [x,y]=points[0];
            await page.waitForFunction(([x,y])=>document.elementFromPoint(x,y)?.hasAttribute("data-annotation-board"),[x,y]);
            await frame.waitForFunction(([x,y])=>document.elementFromPoint(x,y)?.id==="board",[x,y]);
            // With MA controls enabled by default the trusted event lands on
            // the document input surface, then crosses the editor's port.
            await page.evaluate(()=>{
                window.fixtureInput=null;
                window.addEventListener("pointermove",event=>{
                    if(event.isTrusted && event.target.hasAttribute("data-annotation-board"))
                        window.fixtureInput=[event.clientX,event.clientY];
                },{capture:true,once:true});
            });
            await frame.evaluate(()=>{
                window.fixtureAbort?.abort();
                window.fixtureAbort=new AbortController();
                window.fixturePointer=null;
                window.fixtureEvents=[];
                const board=document.getElementById("board");
                for(const type of ["pointerdown","pointerup","pointercancel","lostpointercapture"]) board.addEventListener(type,event=>{
                    window.fixtureEvents.push({type:event.type,trusted:event.isTrusted,buttons:event.buttons});
                },{once:true,signal:window.fixtureAbort.signal});
                board.addEventListener("pointermove",event=>{
                    window.fixturePointer=[event.clientX,event.clientY];
                },{once:true,signal:window.fixtureAbort.signal});
            });
            await page.mouse.move(x,y);
            await frame.waitForFunction(([x,y])=>window.fixturePointer &&
                Math.abs(window.fixturePointer[0]-x)<1 && Math.abs(window.fixturePointer[1]-y)<1,[x,y]);
            assert.deepEqual(await frame.evaluate(()=>window.fixturePointer),await page.evaluate(()=>window.fixtureInput),
                "editor coordinates must match the trusted page input");
            await page.mouse.down();
            for(const [x,y] of points.slice(1)) await page.mouse.move(x,y,{steps:6});
            await page.mouse.up();
            let after=0;
            for(let attempt=0;attempt<20;attempt++) {
                after=await ink(); if(after>before+5) break;
                await page.waitForTimeout(100);
            }
            if(after<=before+5) {
                const state=await frame.evaluate(()=>({events:window.fixtureEvents,buttons:[...document.querySelectorAll('button')]
                    .filter(button=>/Undo|Redo/.test(button.title||button.getAttribute('aria-label')||""))
                    .map(button=>({label:button.title,disabled:button.disabled}))}));
                throw Error(`Mark missing (question ${id}, at ${x},${y}, ink ${before} → ${after}): ${JSON.stringify(state)}`);
            }
        }
        async function check(index,offset=0,horizontal=0) {
            const row=await page.locator(`#step-q${id} .statement`).nth(index).boundingBox();
            const x=row.x-13+horizontal,y=row.y+row.height/2+offset;
            await stroke([[x-10,y-2],[x-4,y+5],[x+11,y-9]]);
        }
        async function assertMarks(indices) {
            const board=await canvas(),bounds=await board.boundingBox();
            const rows=await Promise.all(indices.map(index=>page.locator(`#step-q${id} .statement`).nth(index).boundingBox()));
            const marks=await board.evaluate((node,{bounds,rows})=>{
                const scale=node.width/bounds.width,context=node.getContext("2d");
                return rows.map(row=>{
                    const x=Math.max(0,Math.floor((row.x-bounds.x-28)*scale));
                    const y=Math.max(0,Math.floor((row.y-bounds.y)*scale));
                    const data=context.getImageData(x,y,Math.ceil(32*scale),Math.floor(row.height*scale)).data;
                    let red=0;
                    for(let i=0;i<data.length;i+=4) if(data[i]>data[i+1]+50&&data[i+3]>60) red++;
                    return red;
                });
            },{bounds,rows});
            assert.ok(marks.every(count=>count>5),"all checked rows retain their own actual ink: "+marks.join());
        }
        async function prepareSubmit() {
            await page.mouse.move(700,180);await page.mouse.move(700,4,{steps:8});
            await page.waitForTimeout(250);
            const button=await visible('header [aria-label="Submit"]');
            await page.mouse.move(button.x,button.y);await page.waitForTimeout(250);
            const full=await visible('.inkFlyout:not([hidden]) [data-ink-action="full"]');
            await page.mouse.click(full.x,full.y);
            return visible('.inkCapture[data-scope="full"] button.primary');
        }
        async function submit() {
            const confirm=await prepareSubmit();
            await page.mouse.click(confirm.x,confirm.y);
        }
        async function terminal(expected) {
            for(let i=0;i<70;i++) {
                const state=await inspect("section>output").catch(()=>null);
                if(state?.text?.includes(expected)) return;
                await page.waitForTimeout(100);
            }
            if(process.env.ANNOTATION_EVIDENCE) {
                const fs=require("node:fs"),path=require("node:path");
                const directory=process.env.ANNOTATION_EVIDENCE;
                fs.mkdirSync(directory,{recursive:true});
                const png=await (await canvas()).evaluate(node=>node.toDataURL());
                fs.writeFileSync(path.join(directory,`statement-failure-${id}.png`),Buffer.from(png.split(",")[1],"base64"));
            }
            const rows=await page.locator(".statement").evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().toJSON()));
            throw Error("Unexpected terminal: "+JSON.stringify({id,rows,status:await inspect("section>output"),requests:await worker.evaluate(()=>self.requests),selected:await page.evaluate(()=>selected)}));
        }
        let id=93;
        async function next(kind,duplicate=false,append=false) {
            await page.evaluate(({id,kind,duplicate,append})=>setQuestion(id,kind,duplicate,append),{id:++id,kind,duplicate,append});
            for(let i=0;i<30;i++) {if(await ink()===0) break;await page.waitForTimeout(100);}
            assert.equal(await ink(),0,"a new question has no old ink");
        }
        for(const kind of ["table","list","lines","bare","parenthesized","named"]) {
            if(kind!=="table") await next(kind);
            const native=await settings.evaluate(async url=>{
                const {academyQuestion}=await import("./math-academy/question.mjs");
                const [tab]=await chrome.tabs.query({url});
                const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:"MAIN",func:academyQuestion,args:[null,[],false,{partial:true,dropdown:true}]});
                const [{result:identity}]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:"MAIN",func:academyQuestion,args:[null,[],false,{identityOnly:true}]});
                return {...result,identity};
            },lesson);
            assert.ok(native.statementLayout,JSON.stringify(native));
            assert.equal(native.statementLayout.rows.length,3);
            assert.equal(native.identity.root,`step-q${id}`);
            await check(0,2);await check(2,-2);
            assert.ok(await ink()>15,"real checks were painted");
            await assertMarks([0,2]);
            await submit();await terminal("Filled and verified");
            assert.equal(await page.evaluate(()=>selected),"c",kind);
            assert.equal(await page.evaluate(()=>grades),0,"the original native Submit was not triggered");
        }
        await next("table",false,true);
        assert.equal(await page.locator("#questions>section").count(),2,"the old graded question stays visible");
        await check(0);await check(2);await assertMarks([0,2]);await submit();await terminal("Filled and verified");
        assert.equal(await page.evaluate(()=>selected),"c");
        await next("table",true);await check(0);await check(2);await submit();
        await terminal("do not identify a unique option");assert.equal(await page.evaluate(()=>selected),"");
        await next("table");await check(0);await check(0,4,37);await submit();
        await terminal("positions are unclear");assert.equal(await page.evaluate(()=>selected),"");
        await next("table");await check(0);await stroke([[90,500],[99,508],[115,490]]);await submit();
        await terminal("positions are unclear");assert.equal(await page.evaluate(()=>selected),"");
        await next("table");
        await page.evaluate(id=>document.getElementById(`questionWidget-choiceLetterCircle-${id}-b`).click(),id);
        await check(0);await check(2);
        let overwritePrompt;
        page.once("dialog",async dialog=>{
            overwritePrompt=dialog.message();
            await dialog.dismiss();
        });
        await submit();await terminal("Replacement cancelled");
        assert.match(overwritePrompt,/Replace existing answers/);
        assert.equal(await page.evaluate(()=>selected),"b","cancelling the overwrite preserves the original selection");
        await next("table");await check(0);await check(2);
        const pending=await prepareSubmit();
        await page.evaluate(id=>setQuestion(id,"table"),++id);
        await page.waitForTimeout(650);
        // If the old preview is still visible, attempt its actual confirmation.
        // A stale transaction must not touch the newly active question.
        if(await inspect('.inkCapture[data-scope="full"] button.primary')) await page.mouse.click(pending.x,pending.y);
        await page.waitForTimeout(600);
        assert.equal(await page.evaluate(()=>selected),"");
        assert.equal(await page.evaluate(()=>grades),0);
        assert.equal(await worker.evaluate(()=>self.requests),0);
        console.log("Statement checks passed: real pointer input, numbered tables, lists and lines, slight offsets, ambiguous options and marks, no OCR or grading");
    } finally {await dispose();}
})().catch(error=>{console.error(error);process.exitCode=1;});
