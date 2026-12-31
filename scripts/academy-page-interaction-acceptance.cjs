const assert=require("node:assert/strict");
const {openTestBoard}=require("./acceptance-whiteboard.cjs");

const origin="https://www.mathacademy.com";
const lesson=origin+"/tasks/1/topics/2/lesson";
const review=origin+"/tasks/1/topics/2/review";
const common=`<!doctype html><style>
    body{margin:0;font:18px sans-serif}main{margin:100px 120px;min-height:1300px}
    header{position:fixed;top:0;width:100%;height:42px;background:white;z-index:10}
    .control,button,select,input{display:inline-block;min-width:72px;min-height:38px;margin:8px}
    .control{cursor:pointer;border:1px solid #888;text-align:center}
    .selectList{display:inline-block;position:relative}
    .selectListOptions{position:absolute;top:100%;left:0;background:white;z-index:5}
    .selectListOptions[hidden]{display:none}
    .selectListOptions div{cursor:pointer;padding:12px 30px}
    #statement{width:400px}#blank{width:160px;height:70px}
    #reviewCard{position:absolute;top:640px;left:120px;width:860px;height:120px;background:#e4e9ef;cursor:pointer}
    #lessonPane{position:absolute;top:300px;left:720px;width:300px;height:140px;overflow:auto}
    #lessonPane p{height:480px;margin:0}
</style><header><div id="progressBarNextButton" class="control">Next</div>
<a id="navigate" href="${review}">Review Topic</a></header>`;
const choicePage=common+`<main id="step-choice">
    <p id="statement">Ordinary selectable question text.</p>
    <div class="questionWidget-choiceLetterCircle control" id="a">A <span>x²</span></div>
    <div class="questionWidget-choiceLetterCircle control" id="b">B</div>
    <div class="c758 control" id="help">?</div><br>
    <div class="selectList"><div class="selectListFrame control" id="dropdown">Choose</div>
        <div class="selectListOptions" hidden><div id="one">One</div><div id="two">Two</div></div></div>
    <select id="native"><option>One</option><option>Two</option></select>
    <select id="nativeList" size="2"><option>One</option><option id="nativeTwo">Two</option></select>
    <div class="questionWidget-submitButton control" id="submit">Submit</div>
    <input id="blank"><div id="reviewCard"><span>Review card and formula content</span></div>
    <div id="lessonPane"><p>Scrollable lesson content.</p></div><div style="height:760px"></div><button id="below">Below</button>
</main><script>
    window.events=[];
    const record=(id,event)=>events.push([id,event.isTrusted]);
    for(const id of ["a","b","help","progressBarNextButton","below","reviewCard"])
        document.getElementById(id).onclick=event=>record(id,event);
    const dropdown=document.getElementById("dropdown");
    const menu=document.querySelector(".selectListOptions");
    dropdown.onmousedown=event=>{record("dropdown",event);menu.hidden=!menu.hidden;};
    for(const id of ["one","two"])
        document.getElementById(id).onmousedown=event=>{record(id,event);dropdown.textContent=event.target.textContent;menu.hidden=true;};
    document.getElementById("submit").onmousedown=event=>record("submit",event);
    document.getElementById("native").onclick=event=>record("native",event);
    document.getElementById("nativeList").onchange=event=>record("nativeList",event);
    window.studentLesson={taskId:1,topicId:2,step:{id:"choice",questionWidget:{
        submitButton:document.getElementById("submit"),answerSubmitted:false,getStudentAnswer(){return {selectedChoice:null};}
    }}};
</script>`;
const fillPage=common+`<main><div id="step-current"><div id="question">Write the number seven.
    <input id="blank"><button id="submit">Submit</button></div></div></main><script>
    const input=document.getElementById("blank"),submitButton=document.getElementById("submit");
    window.grades=0;
    submitButton.onclick=event=>{if(event.isTrusted && input.value==="7") window.grades++;};
    window.studentReview={taskId:1,topicId:2,step:{id:"current",questionWidget:{
        submitButton,answerSubmitted:false,getStudentAnswer(){return {freeResponseAnswers:input.value?[input.value]:[]};}
    }}};
</script>`;

(async()=>{
    const {browser,dispose}=await openTestBoard({width:1100,height:760},{fixtureHosts:["https://example.test/*"]});
    try {
        const worker=browser.serviceWorkers()[0]??await browser.waitForEvent("serviceworker");
        await browser.route("https://**/*",route=>{
            const url=route.request().url();
            if(url===lesson) return route.fulfill({contentType:"text/html",body:choicePage});
            if(url===review) return route.fulfill({contentType:"text/html",body:fillPage});
            if(url===origin+"/learn") return route.fulfill({contentType:"text/html",body:'<div id="dailyGoalPoints">23/90 XP</div>'});
            if(url==="https://example.test/") return route.fulfill({contentType:"text/html",body:common+'<main><button id="generic">Button</button></main>'});
            return route.abort();
        });
        const options=await browser.newPage();
        await options.goto(new URL("options.html",worker.url()).href);
        await options.evaluate(async()=>{
            const {record}=await import("./board-store.mjs");
            await chrome.storage.local.set({whiteboardLanguage:"en",academyFocusMode:false});
            await record("accounts","current",()=>({accountId:"fixture",token:crypto.randomUUID()}));
            await record("accounts","preferences.fixture",()=>({preferences:{outputFormat:"text",exitAfterRecognition:false}}));
        });
        await worker.evaluate(()=>{
            self.requests=0;
            self.fetch=async(url,{body}={})=>{
                if(!url.endsWith("/recognize")) throw Error("Unexpected recognition route "+url);
                const data=JSON.parse(body);
                if(!data.png) throw Error("Missing real handwriting");
                self.requests++;
                return Response.json({latex:"7",detectedType:"text"});
            };
        });
        const setting=options.locator("#page-clicks"),adapter=options.locator("#page-click-site");
        await options.waitForFunction(()=>!document.getElementById("page-click-site").disabled);
        assert.equal(await setting.isChecked(),true);
        assert.equal(await adapter.inputValue(),"math-academy");
        assert.equal(await adapter.isDisabled(),false);
        const page=browser.pages()[0];
        await page.goto(lesson);
        await page.bringToFront();
        // Keep the closed shadow root inaccessible to the web page. Only the
        // extension's own test context reads its geometry and visible mode.
        async function inspect(selector) {
            return worker.evaluate(async({url,selector})=>{
                const [tab]=await chrome.tabs.query({url});
                const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:selector=>{
                    const root=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]"));
                    const item=root?.querySelector(selector),box=item?.getBoundingClientRect();
                    if(!box?.width || !box.height || item.hidden) return null;
                    return {x:box.x+box.width/2,y:box.y+box.height/2,clip:item.style.clipPath,text:item.textContent,
                        revealed:item.hasAttribute("data-revealed"),
                        inert:root.querySelector("section").inert};
                },args:[selector]});
                return result;
            },{url:page.url(),selector});
        }
        async function visible(selector) {
            for(let i=0;i<100;i++) {
                const item=await inspect(selector).catch(()=>null);
                if(item && !item.inert) return item;
                await page.waitForTimeout(100);
            }
            throw Error("Missing visible "+selector);
        }
        async function open(mode) {
            await page.locator("[data-annotation-board]").waitFor({state:"attached"});
            assert.equal(await worker.evaluate(async({url,mode})=>{
                const [tab]=await chrome.tabs.query({url});
                return chrome.tabs.sendMessage(tab.id,{board:"open",mode},{frameId:0});
            },{url:page.url(),mode}),true);
            await visible("iframe."+mode);
        }
        async function canvas() {
            await visible("iframe.page");
            return page.frames().find(frame=>frame.url().includes("whiteboard.html")).locator("#board");
        }
        async function ink() {
            return (await canvas()).evaluate(node=>{
                const data=node.getContext("2d").getImageData(0,0,node.width,node.height).data;
                let red=0;
                for(let i=0;i<data.length;i+=4) if(data[i]>data[i+1]+50 && data[i+3]>60) red++;
                return red;
            });
        }
        async function draw(x,y,dx=60,dy=30) {
            const board=await canvas(),frame=await (await board.elementHandle()).ownerFrame();
            await page.waitForFunction(([x,y])=>document.elementFromPoint(x,y)?.hasAttribute("data-annotation-board"),[x,y]);
            await frame.waitForFunction(([x,y])=>document.elementFromPoint(x,y)?.id==="board",[x,y]);
            await page.mouse.move(x,y);
            await page.mouse.down();
            await page.mouse.move(x+dx,y+dy,{steps:14});
            await page.mouse.up();
            await page.waitForTimeout(250);
        }
        async function hit(selector,allowed) {
            const el=page.locator(selector);
            await el.scrollIntoViewIfNeeded();
            await page.waitForFunction(({selector,allowed})=>{
                const element=document.querySelector(selector),box=element?.getBoundingClientRect();
                if(!box?.width || !box.height) return false;
                const x=box.x+box.width/2,y=box.y+box.height/2;
                const target=document.elementFromPoint(x,y);
                return allowed?element.contains(target):target?.hasAttribute("data-annotation-board");
            },{selector,allowed},{timeout:6000}).catch(async error=>{
                const state=await page.evaluate(selector=>{
                    const box=document.querySelector(selector).getBoundingClientRect();
                    const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
                    return {box:box.toJSON(),hit:hit?.outerHTML.slice(0,300),scroll:scrollY};
                },selector);
                throw Error("Unexpected hit "+selector+" allowed="+allowed+" "+JSON.stringify({
                    state,page:await inspect("iframe.page"),paper:await inspect("iframe.paper"),
                    setting:await worker.evaluate(()=>chrome.storage.local.get(["whiteboardPageClicks","whiteboardPageClickSite"]))
                }),{cause:error});
            });
            const box=await el.boundingBox();
            return [box.x+box.width/2,box.y+box.height/2];
        }
        async function visibleRed(x,y) {
            // Check actual composited pixels, not the unclipped editor bitmap.
            for(let i=0;i<20;i++) {
                const png=await page.screenshot({clip:{x:x-4,y:y-4,width:9,height:9}});
                const red=await page.evaluate(async bytes=>{
                    const bitmap=await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:"image/png"}));
                    const raster=document.createElement("canvas");
                    raster.width=bitmap.width;raster.height=bitmap.height;
                    const ctx=raster.getContext("2d");ctx.drawImage(bitmap,0,0);bitmap.close();
                    const pixels=ctx.getImageData(0,0,raster.width,raster.height).data;
                    return pixels.some((value,index)=>index%4===0 && value>pixels[index+1]+65 && value>pixels[index+2]+65);
                },[...png]);
                if(red) return true;
                await page.waitForTimeout(100);
            }
            return false;
        }
        await open("page");
        assert.match((await visible("iframe.page")).clip,/^path\(/);
        await draw(700,180);
        assert.ok(await ink()>10);
        const choice=await hit("#a",true);
        await draw(90,choice[1],choice[0]-55,0);
        assert.deepEqual(await page.evaluate(()=>events),[],"a stroke crossing a control does not activate it");
        assert.ok(await visibleRed(...choice),"ink remains visible over the choice and formula");
        const submitPoint=await hit("#submit",true);
        await draw(400,submitPoint[1],110,0);
        assert.ok(await visibleRed(...submitPoint),"ink remains visible over Submit");
        assert.deepEqual(await page.evaluate(()=>events),[],"writing across Submit does not activate it");
        const card=await hit("#reviewCard",true);
        const beforeCard=await ink();
        await draw(30,card[1],card[0]+10,0);
        if(!await visibleRed(...card)) {
            if(process.env.ANNOTATION_EVIDENCE) await page.screenshot({path:process.env.ANNOTATION_EVIDENCE+"/ink-card.png"});
            throw Error("Ink is not visible over the review card "+JSON.stringify({card,beforeCard,ink:await ink()}));
        }
        await page.mouse.click(...card);
        assert.deepEqual(await page.evaluate(()=>events),[["reviewCard",true]],"the card still receives a native click");
        await page.evaluate(()=>events.length=0);
        const cdp=await page.context().newCDPSession(page);
        const penY=card[1]+10;
        await cdp.send("Input.dispatchMouseEvent",{type:"mouseMoved",x:card[0]-100,y:penY,pointerType:"pen"});
        await cdp.send("Input.dispatchMouseEvent",{type:"mousePressed",x:card[0]-100,y:penY,button:"left",buttons:1,clickCount:1,pointerType:"pen",force:.7});
        for(let i=1;i<=8;i++) await cdp.send("Input.dispatchMouseEvent",{type:"mouseMoved",x:card[0]-100+i*20,y:penY,button:"left",buttons:1,pointerType:"pen",force:.7});
        await cdp.send("Input.dispatchMouseEvent",{type:"mouseReleased",x:card[0]+60,y:penY,button:"left",buttons:0,clickCount:1,pointerType:"pen"});
        await cdp.detach();
        assert.ok(await visibleRed(card[0],penY),"a pen stroke can start inside the native card");
        assert.deepEqual(await page.evaluate(()=>events),[],"pen ink does not activate the card");
        // Sample at the first paint opportunity of each scroll event, without
        // waiting for the editor or a screenshot round trip. Use a vertical
        // strip through the card stroke, away from the pen stroke below it.
        async function followCard() {
            return worker.evaluate(async({url,x,y})=>{
                const [tab]=await chrome.tabs.query({url});
                const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},args:[x,y],func:async(x,y)=>{
                    const root=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]"));
                    const strip=document.createElement("canvas");
                    strip.width=1;strip.height=innerHeight;
                    const ctx=strip.getContext("2d",{willReadFrequently:true});
                    const misses=[],errors=[],intervals=[];
                    let last;
                    for(let n=1;n<=40;n++) {
                        const next=new Promise(resolve=>window.addEventListener("scroll",()=>requestAnimationFrame(resolve),{once:true}));
                        scrollTo(0,(n<=20?n:40-n)*14);
                        const now=await next;
                        if(last) intervals.push(now-last);
                        last=now;
                        const canvas=[...root.querySelectorAll("canvas")].find(node=>node.getClientRects().length);
                        if(!canvas) {misses.push(n);continue;}
                        const box=canvas.getBoundingClientRect();
                        ctx.clearRect(0,0,1,strip.height);
                        ctx.drawImage(canvas,box.x-x,box.y,box.width,box.height);
                        const bytes=ctx.getImageData(0,0,1,strip.height).data;
                        const rows=[];
                        for(let i=0;i<bytes.length;i+=4)
                            if(bytes[i]>bytes[i+1]+50 && bytes[i+3]>55) rows.push(i/4+.5);
                        if(!rows.length) {misses.push(n);continue;}
                        const expected=y-scrollY;
                        errors.push(Math.min(...rows.map(row=>Math.abs(row-expected))));
                    }
                    const p95=values=>values.sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1];
                    return {frames:errors.length,missing:misses.length,aligned:errors.filter(n=>n<=2).length,
                        p95ErrorPx:p95(errors),maxErrorPx:Math.max(...errors),p95IntervalMs:p95(intervals)};
                }});
                return result;
            },{url:page.url(),x:card[0]-140,y:card[1]});
        }
        const motion=await followCard();
        console.log("MA card scroll",JSON.stringify(motion));
        assert.equal(motion.aligned,40,"ink follows both directions within two CSS pixels on the first frame");
        await page.evaluate(y=>scrollTo(0,y-56),card[1]);
        assert.ok(await visibleRed(card[0]-140,56),"ink is visible below the navigation");
        await page.evaluate(()=>document.querySelector("header").style.height="76px");
        await page.waitForTimeout(180);
        assert.equal(await visibleRed(card[0]-140,56),false,"body ink passes behind the resized fixed navigation");
        await page.evaluate(()=>{document.querySelector("header").style.height="";scrollTo(0,0);});
        assert.ok(await visibleRed(...card),"scrolling back restores the complete stroke");
        await draw(760,400,90,0);
        await page.evaluate(()=>document.querySelector("#lessonPane").scrollTop=60);
        assert.ok(await visibleRed(800,340),"ink follows a nested scrollport");
        assert.ok(await visibleRed(...card),"outer ink stays put when only the lesson pane moves");
        await page.evaluate(()=>document.querySelector("#lessonPane").scrollTop=125);
        await page.waitForTimeout(180);
        assert.equal(await visibleRed(800,275),false,"ink cannot escape the lesson pane");
        await page.evaluate(()=>document.querySelector("#lessonPane").style.top="340px");
        await page.evaluate(()=>document.querySelector("#lessonPane").scrollTop=0);
        assert.ok(await visibleRed(800,440),"ink follows its pane after layout changes");
        await page.setViewportSize({width:1040,height:740});
        assert.ok(await visibleRed(800,440),"resizing the window preserves the anchor");
        await page.setViewportSize({width:1100,height:760});
        const frame=await (await (await canvas()).elementHandle()).ownerFrame();
        const bottomTray=frame.locator('#tools');
        const tabBox=await visible('.inkEdgeTab[data-edge="bottom"]');
        assert.equal(tabBox.y,751,"bottom tab is fixed to the viewport edge");
        await page.mouse.move(550,755);
        await bottomTray.evaluate(node=>new Promise((resolve,reject)=>{
            const timeout=setTimeout(()=>{observer.disconnect();reject(Error("Bottom tray did not reveal"));},3000);
            const check=()=>{if(node.hasAttribute("data-revealed")){clearTimeout(timeout);observer.disconnect();resolve();}};
            const observer=new MutationObserver(check);observer.observe(node,{attributes:true});check();
        })).catch(async error=>{
            const hit=await page.evaluate(()=>document.elementFromPoint(550,755)?.outerHTML.slice(0,200));
            const childHit=await frame.evaluate(()=>document.elementFromPoint(550,755)?.outerHTML.slice(0,200));
            if(process.env.ANNOTATION_EVIDENCE) await page.screenshot({path:process.env.ANNOTATION_EVIDENCE+"/ink-bottom.png"});
            throw Error("Bottom tray did not reveal "+JSON.stringify({hit,childHit,tabBox,frame:await inspect("iframe.page")}),{cause:error});
        });
        const penButton=await frame.getByRole("button",{name:"Pen",exact:true}).boundingBox();
        await page.mouse.click(penButton.x+penButton.width/2,penButton.y+penButton.height/2);
        assert.deepEqual(await page.evaluate(()=>events),[],"bottom tools remain clickable over the card");
        await page.mouse.move(700,180);
        await frame.waitForFunction(()=>!document.getElementById("tools").hasAttribute("data-revealed"),null,{timeout:5000}).catch(async error=>{
            const state=await frame.evaluate(()=>({active:document.activeElement?.outerHTML.slice(0,200),hover:document.getElementById("tools").matches(":hover"),focus:document.getElementById("tools").matches(":focus-within")}));
            throw Error("Bottom tray did not hide "+JSON.stringify(state),{cause:error});
        });
        await page.mouse.move(550,2);
        await page.waitForTimeout(250);
        assert.equal((await inspect('.inkEdgeTray[data-edge="top"]')).revealed,true);
        await page.mouse.move(700,180);
        await page.waitForTimeout(300);
        assert.equal((await inspect('.inkEdgeTray[data-edge="top"]')).revealed,false);
        for(const id of ["a","b","help","progressBarNextButton","dropdown","two","submit"]) {
            await page.mouse.click(...await hit("#"+id,true));
        }
        await page.mouse.click(...await hit("#native",true));
        await page.waitForFunction(()=>document.activeElement?.id==="native");
        // The headless browser does not expose the native select popup to
        // CDP, even on a page without the extension. Exercise its actual
        // click/focus and select a real option in a visible native list.
        await page.keyboard.press("Escape");
        const nativeOption=await page.locator("#nativeTwo").boundingBox();
        await page.mouse.click(nativeOption.x+nativeOption.width/2,nativeOption.y+nativeOption.height/2);
        assert.equal(await page.locator("#nativeList").inputValue(),"Two");
        assert.deepEqual(await page.evaluate(()=>events),[
            ["a",true],["b",true],["help",true],["progressBarNextButton",true],
            ["dropdown",true],["two",true],["submit",true],["native",true],["nativeList",true],
        ]);
        const [x,y]=await hit("#blank",false);
        const before=await ink();
        await draw(x-18,y-12,36,20);
        assert.ok(await ink()>before,"write directly on the answer blank");
        assert.equal(await page.locator("#blank").inputValue(),"");
        const p=await hit("#statement",false);
        await draw(...p,80,0);
        assert.equal(await page.evaluate(()=>getSelection().toString()),"");
        await page.mouse.click(...await hit("#below",true));
        assert.deepEqual(await page.evaluate(()=>events.at(-1)),["below",true]);
        assert.equal((await visible('.inkEdgeTab[data-edge="bottom"]')).y,tabBox.y,"bottom tab stays fixed after scrolling");
        assert.equal((await visible('.inkEdgeTab[data-edge="top"]')).y,9,"top tab stays fixed after scrolling");
        await page.evaluate(()=>scrollTo(0,0));
        await page.mouse.click(...await hit("#navigate",true));
        await page.waitForURL(review);
        await canvas();
        const binding=await options.evaluate(async review=>{
            const {academyQuestion}=await import("./math-academy/question.mjs");
            const [tab]=await chrome.tabs.query({url:review});
            const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:"MAIN",
                func:academyQuestion,args:[null,[],false,{partial:true,dropdown:true}]});
            return result;
        },review);
        assert.deepEqual(binding.snapshot.context.fields.map(field=>[field.id,field.format]),[["s1","text"]]);
        assert.equal(await ink(),0,"new page has its own ink");
        const field=await hit("#blank",false);
        await draw(field[0]-22,field[1]-20,40,30);
        assert.equal(await page.locator("#blank").inputValue(),"");
        await page.mouse.move(700,180);
        await page.mouse.move(700,4,{steps:8});
        await page.waitForTimeout(250);
        const submit=await visible('header [aria-label="Submit"]');
        await page.mouse.move(submit.x,submit.y);
        await page.waitForTimeout(250);
        const full=await visible('.inkFlyout:not([hidden]) [data-ink-action="full"]');
        await page.mouse.click(full.x,full.y);
        const confirm=await visible('.inkCapture[data-scope="full"] button.primary');
        await page.mouse.click(confirm.x,confirm.y);
        await page.waitForFunction(()=>document.getElementById("blank").value==="7",null,{timeout:8000}).catch(async error=>{
            throw Error("Fill failed: "+JSON.stringify({status:await inspect("section>output"),requests:await worker.evaluate(()=>self.requests)}),{cause:error});
        });
        assert.equal(await worker.evaluate(()=>self.requests),1);
        assert.equal(await page.evaluate(()=>window.grades),0);
        await visible("iframe.page");
        await page.mouse.click(...await hit("#submit",true));
        assert.equal(await page.evaluate(()=>window.grades),1);
        // Generated completion markup may have no classes, roles or inline
        // handler attributes. Its native Continue is still a pointer control.
        await page.evaluate(()=>{
            document.querySelector("main").hidden=true;
            const screen=document.createElement("div");
            screen.id="generated-result";
            screen.style.cssText="position:absolute;left:200px;top:150px;width:650px";
            screen.innerHTML=`<h1>Congratulations! You've completed the review.</h1>
                <p>You've been awarded points for this practice activity.</p>
                <div id="completion-actions"><div style="cursor:pointer;width:160px;height:40px"><span>Continue</span></div></div>`;
            window.completed=[];
            screen.querySelector("#completion-actions > div").onclick=event=>completed.push(event.isTrusted);
            document.body.append(screen);
        });
        await visible("iframe.page");
        const completionInk=await ink();
        await page.mouse.click(...await hit("#completion-actions > div:has(> span)",true));
        assert.deepEqual(await page.evaluate(()=>completed),[true]);
        assert.equal(await ink(),completionInk,"native completion click does not mark the canvas");
        await hit("#generated-result p",false);
        await page.goBack();
        await page.waitForURL(lesson);
        await canvas();
        assert.ok(await ink()>10,"original page ink survives navigation");
        // A repeated shortcut on the current default leaves its ink available.
        await worker.evaluate(()=>chrome.storage.local.set({whiteboardShortcutMode:"page"}));
        const accepted=await worker.evaluate(async url=>{
            const [tab]=await chrome.tabs.query({url});
            return chrome.tabs.sendMessage(tab.id,{board:"shortcut",mode:"page",until:Date.now()+1500},{frameId:0});
        },lesson);
        assert.equal(accepted,true);
        await page.keyboard.press("Alt+w");
        // The browser command is dispatched asynchronously. Give it a chance
        // to read the current shortcut preference before changing that setting.
        await page.waitForTimeout(300);
        await visible("iframe.page");
        assert.ok(await ink()>10);
        await worker.evaluate(()=>chrome.storage.local.set({whiteboardShortcutMode:"paper"}));
        assert.equal(await worker.evaluate(async url=>{
            const [tab]=await chrome.tabs.query({url});
            return chrome.tabs.sendMessage(tab.id,{board:"shortcut",mode:"paper",until:Date.now()+1500},{frameId:0});
        },lesson),true);
        await visible("iframe.paper");
        await page.waitForTimeout(200);
        await open("page");
        await setting.uncheck();
        await page.bringToFront();
        const blocked=await hit("#a",false);
        const disabledEvents=await page.evaluate(()=>events.length);
        await draw(blocked[0]-18,blocked[1]+8,36,0);
        assert.ok(await visibleRed(blocked[0],blocked[1]+8),"mouse can write on choices when clicks are off");
        assert.equal(await page.evaluate(()=>events.length),disabledEvents);
        const withoutClicks=await followCard();
        console.log("MA card scroll with clicks off",JSON.stringify(withoutClicks));
        assert.equal(withoutClicks.aligned,40,"the same scroll path works with clicks disabled");
        await options.reload();
        await options.waitForFunction(()=>!document.getElementById("page-clicks").disabled);
        assert.equal(await setting.isChecked(),false,"explicit opt-out survives reopening settings");
        assert.equal(await adapter.isDisabled(),true);
        await setting.check();
        await page.bringToFront();
        await hit("#a",true);
        const editor=await canvas();
        await editor.focus();
        await page.keyboard.press("Escape");
        await page.waitForFunction(()=>document.elementFromPoint(700,180)?.hasAttribute("data-annotation-board")===false);
        await options.waitForFunction(async lesson=>{
            const [tab]=await chrome.tabs.query({url:lesson});
            const key="academy-board-mode-"+tab.id;
            return !Object.hasOwn(await chrome.storage.session.get(key),key);
        },lesson);
        await page.reload();
        await page.locator("[data-annotation-board]").waitFor({state:"attached"});
        assert.equal(await inspect("iframe.page"),null,"an explicitly closed board is not restored");
        await page.goto("https://example.test/");
        await worker.evaluate(async()=>{
            const [tab]=await chrome.tabs.query({url:"https://example.test/"});
            await chrome.scripting.executeScript({target:{tabId:tab.id},files:["host.js"]});
        });
        await open("page");
        await hit("#generic",false);
        assert.equal((await visible("iframe.page")).clip,"");
        await options.close();
        console.log("PASS MA native controls, protected handwriting, direct submit, page restore, active shortcut and site gating");
    } finally {await dispose();}
})().catch(error=>{console.error(error);process.exitCode=1;});
