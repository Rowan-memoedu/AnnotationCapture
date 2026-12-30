const {openTestBoard}=require("./acceptance-whiteboard.cjs");
const assert=require("node:assert/strict");
const path=require("node:path");
(async()=>{
    const {browser,dispose}=await openTestBoard({width:1440,height:890});
    try {
        const worker=browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker",{timeout:10000});
        assert.match(worker.url(),/gdejildelbenfhefjohighebigmnmame/);
        const options=await browser.newPage();
        await options.goto("chrome-extension://gdejildelbenfhefjohighebigmnmame/options.html");
        await options.getByText("笔色",{exact:true}).waitFor({state:"attached",timeout:5000});
        assert.equal(await options.locator("#version").innerText(),"v"+require("../browser/manifest.json").version);
        const page=browser.pages()[0];
        await page.bringToFront();
        const errors=[];
        page.on("pageerror",error=>errors.push(error.message));
        page.on("console",item=>{if(item.type()==="error") console.warn(item.text().slice(0,160));});
        await page.route("https://www.mathacademy.com/learn",route=>route.fulfill({contentType:"text/html",
            body:'<!doctype html><style>body{margin:0}#wrap{width:1120px;margin:auto}#header{position:fixed;top:0;height:70px;z-index:10;background:#f5f9fc}#content{margin-top:100px}p{height:180px}</style><div id="wrap"><div id="header"><div id="progressBar">Progress</div></div><main id="content">'+
                '<div id="random"><div class="sidebarFrame"><span id="topicName">Topic</span></div></div><div><div class="exampleQuestion">'+
                '<div id="step-q123" style="height:120px">Question <span id="answer">choose</span></div>'+
                Array.from({length:20},(_,i)=>'<p id="para'+i+'">Question '+i+'</p>').join("")+'</div></div></main></div>'}));
        await page.goto("https://www.mathacademy.com/learn");
        await page.locator("[data-annotation-board]").waitFor({state:"attached",timeout:8000});
        assert.equal(await page.locator("[data-annotation-board]").evaluate(el=>el.shadowRoot),null);
        const open=async mode=>{
            const ok=await worker.evaluate(async mode=>{
                const [tab]=await chrome.tabs.query({url:"https://www.mathacademy.com/*"});
                return chrome.tabs.sendMessage(tab.id,{board:"open",mode},{frameId:0});
            },mode);
            assert.equal(ok,true,"Open "+mode);
            // The editor reuses both frames. The last-created frame can be
            // hidden after switching back to the first drawing surface.
            const candidates=page.frames().filter(child=>child.url().includes("whiteboard.html"));
            const shown=await Promise.all(candidates.map(async child=>
                (await child.frameElement()).evaluate((node,name)=>!node.hidden && node.classList.contains(name),mode)));
            const frame=candidates[shown.indexOf(true)];
            assert.ok(frame,"visible editor for "+mode);
            const canvas=frame.locator("#board");
            await canvas.waitFor({timeout:5000});
            return canvas;
        };
        const draw=async canvas=>{
            const b=await canvas.boundingBox();
            assert.ok(b.width>280);
            await page.mouse.move(b.x+210,b.y+141);
            await page.mouse.down();
            await page.mouse.move(b.x+276,b.y+166,{steps:17});
            await page.mouse.up();
            await page.waitForTimeout(220);
        };
        const ink=canvas=>canvas.evaluate(node=>{
            const data=node.getContext("2d").getImageData(0,0,node.width,node.height).data;
            let red=0;
            for(let i=0;i<data.length;i+=4) if(data[i]>data[i+1]+50 && data[i+3]>60) red++;
            return red;
        });
        const first=open("paper");
        const cdp=await browser.newCDPSession(page);
        // Select the first-run language with a real key. A closed shadow tree
        // is deliberately inaccessible to the site.
        let choosing=false;
        for(let attempt=0;attempt<100;attempt++) {
            const {nodes}=await cdp.send("Accessibility.getFullAXTree");
            if(nodes.some(n=>n.role.value==="dialog" && n.name?.value.includes("Whiteboard language"))) {
                choosing=true;
                break;
            }
            await page.waitForTimeout(100);
        }
        assert.ok(choosing,"first-use language dialog");
        await page.keyboard.press("Enter");
        let paper=await first;
        assert.equal(await worker.evaluate(async()=> (await chrome.storage.local.get("whiteboardLanguage")).whiteboardLanguage),"zh-CN");
        const shadow=async selector=>worker.evaluate(async selector=>{
            const [tab]=await chrome.tabs.query({url:"https://www.mathacademy.com/*"});
            const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:selector=>{
                const node=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]")).querySelector(selector);
                if(!node) return null;
                const rect=node.getBoundingClientRect();
                return {x:rect.x+rect.width/2,y:rect.y+rect.height/2,shown:node.hasAttribute("data-revealed"),
                    width:rect.width,height:rect.height,text:node.textContent,
                    actions:[...node.querySelectorAll("button[data-ink-action]")].map(b=>b.dataset.inkAction),
                    visible:[...node.querySelectorAll("button[data-ink-action]")].filter(b=>b.offsetWidth).map(b=>b.dataset.inkAction),
                    hidden:node.hidden,count:node.options?.length,disabled:node.disabled,value:node.value};
            },args:[selector]});
            return result;
        },selector);
        const touch=async (name,click=false)=>{
            const item=await shadow('[aria-label="'+name+'"]');
            assert.ok(item && !item.hidden,name);
            await page.mouse.move(item.x,item.y,{steps:6});
            if(click) await page.mouse.click(item.x,item.y);
            await page.waitForTimeout(195);
        };
        const edges=async canvas=>{
            const b=await canvas.boundingBox();
            const frame=await (await canvas.elementHandle()).ownerFrame();
            const tools=frame.locator("#tools");
            assert.equal((await shadow(".inkEdgeTray")).shown,false);
            assert.equal(await tools.getAttribute("data-revealed"),null);
            // Enter the new iframe before moving to its edge. The compositor
            // can route the very first event to the previous surface.
            await page.mouse.move(b.x+100,b.y+112);
            await page.mouse.move(b.x+100,b.y+5,{steps:7});
            await page.waitForTimeout(200);
            assert.equal((await shadow(".inkEdgeTray")).shown,true);
            const initial=await shadow("header");
            const shown=".inkFlyout:not([hidden])";
            const checkFlyout=async label=>{
                const bar=await shadow("header"), box=await shadow(shown);
                assert.deepEqual(bar,initial,"opening actions cannot move the header");
                assert.ok(box && box.y-box.height/2>bar.y+bar.height/2,"detached popover");
                assert.ok(box.x-box.width/2>=b.x && box.x+box.width/2<=b.x+b.width);
                assert.deepEqual(box.actions,["region","full"]);
                assert.deepEqual(box.visible,box.actions);
                for(const name of ["区域识别","全屏识别"]) {
                    const option=await shadow(shown+' [aria-label="'+name+'"]');
                    assert.ok(option?.width>0 && option.text==="" && !option.disabled,label+" · "+name);
                }
                assert.equal((await shadow(shown+" :is(select,input)"))?.width || 0,0);
            };
            await touch("提交");
            assert.equal(await worker.evaluate(async()=>{
                const [tab]=await chrome.tabs.query({url:"https://www.mathacademy.com/*"});
                const [res]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
                    const root=chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-annotation-board]"));
                    return [...root.querySelectorAll(".inkTool")].every(b=>!b.textContent.trim() && b.getAttribute("aria-label"));
                }});
                return res.result;
            }),true);
            let hint;
            for(let i=0;i<16&&!hint;i++) {
                await page.waitForTimeout(100);
                hint=await shadow(".inkHoverLabel:not([hidden])");
            }
            if(!hint && process.env.ANNOTATION_EVIDENCE) {
                await page.screenshot({path:path.join(process.env.ANNOTATION_EVIDENCE,"hover-failure.png")});
                console.log("missed hint",await shadow(".inkEdgeTray"),await shadow('[aria-label="提交"]'),await shadow(".inkTool:hover"));
            }
            assert.ok(hint?.x>0,"hovering the icon should display its label");
            if(canvas===paper) {
                // Exercise a guest becoming linked while the pointer rests on
                // Submit. Wait for the real journal switch, not a fixed delay.
                await options.evaluate(async()=>{
                    const {record}=await import("./board-store.mjs");
                    chrome.runtime.onMessage.addListener(msg=>{
                        if(msg?.scope==="whiteboard" && msg.action==="load") window.linkedLoad=true;
                    });
                    await record("accounts","current",()=>({accountId:"offline-fixture",source:"desktop"}));
                });
                await options.waitForFunction(()=>window.linkedLoad,null,{timeout:5000});
                assert.equal((await shadow(".inkEdgeTray")).shown,true,"linking must not close the toolbar");
                assert.ok(await shadow(".inkHoverLabel:not([hidden])"),"linking must preserve the hover label");
            }
            await checkFlyout("提交");
            if(process.env.ANNOTATION_EVIDENCE && canvas===paper)
                await page.screenshot({path:path.join(process.env.ANNOTATION_EVIDENCE,"submit.png")});
            const option=async (name,click=false)=>{
                const item=await shadow(shown+' [aria-label="'+name+'"]');
                await page.mouse.move(item.x,item.y,{steps:12});
                if(click) await page.mouse.click(item.x,item.y);
                await page.waitForTimeout(160);
            };
            const stage=".inkCapture[open]";
            const places=stage+' input[type=number]';
            const submenu=async name=>{
                await option(name);
                for(const title of ["CAS","小数识别"]) {
                    const item=await shadow(shown+' [aria-label="'+title+'"]');
                    assert.ok(item.width>0 && !item.text, name+" · "+title);
                }
            };
            await submenu("区域识别");
            await submenu("全屏识别");
            await option("小数识别",true);
            async function checkBackground() {
                const show=stage+' [data-capture-toggle=show]';
                const include=stage+' [data-capture-toggle=include]';
                for(let i=0;i<50 && !(await shadow(show))?.width;i++) await page.waitForTimeout(80);
                const toggle=await shadow(show);
                assert.equal(toggle?.text,"忽略网页","the actual tab is shown by default");
                assert.equal((await shadow(include)).text,"网页纳入识别");
                assert.ok(await shadow(stage+' .inkCrop[data-page=live]'));
                if(process.env.ANNOTATION_EVIDENCE) await page.screenshot({path:path.join(process.env.ANNOTATION_EVIDENCE,
                    canvas===paper?"split-background.png":"overlay-background.png")});
                await page.mouse.click(toggle.x,toggle.y);
                const restore=await shadow(show);
                assert.equal(restore.text,"显示网页");
                assert.equal((await shadow(include)).hidden,true);
                await page.mouse.click(restore.x,restore.y);
                assert.equal((await shadow(include)).hidden,false);
                assert.equal((await shadow(include)).text,"网页纳入识别");
            }
            await checkBackground();
            const input=await shadow(places);
            assert.ok(input?.width>0,"precision appears outside the preview");
            await page.mouse.click(input.x,input.y);
            await page.keyboard.press("ControlOrMeta+a");
            await page.keyboard.type("0");
            await page.keyboard.press("Tab");
            await page.keyboard.press("Escape");
            await page.mouse.move(b.x+110,b.y+100);
            await page.mouse.move(b.x+110,b.y+5);
            await page.waitForTimeout(290);
            await touch("识别");
            await checkFlyout("识别");
            await submenu("全屏识别");
            await option("小数识别",true);
            assert.equal((await shadow(places)).value,"0","one precision for both commands, including zero");
            await page.keyboard.press("Escape");
            await page.mouse.move(b.x+100,b.y+110);
            await page.mouse.move(b.x+100,b.y+5);
            await page.waitForTimeout(270);
            await touch("识别");
            await option("区域识别",true);
            await checkBackground();
            assert.equal((await shadow(stage+' [aria-label="识别类型"]')).count,11);
            assert.ok((await shadow(stage+'[data-scope=region] .inkCrop')).width>0);
            await page.keyboard.press("Escape");
            await page.mouse.move(b.x+b.width/2,b.y+300,{steps:12});
            await page.waitForTimeout(410);
            assert.equal((await shadow(".inkEdgeTray")).shown,false,"return from the shelf into the canvas");
            assert.equal(await shadow(shown),null,"close the shelf too");
            if(canvas===paper) {
                const tap=async selector=>{
                    const {x,y,width}=await shadow(selector);
                    assert.ok(width>0,selector);
                    await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
                    await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
                    await page.waitForTimeout(260);
                };
                await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true});
                try {
                    await tap('.inkEdgeTab[data-edge=top]');
                    await tap('header [aria-label="提交"]');
                    await tap(shown+' [aria-label="区域识别"]');
                    assert.ok((await shadow(shown+' [aria-label="CAS"]')).width>0,"tap survives finger-up before click");
                    await page.keyboard.press("Escape");
                    await page.keyboard.press("Escape");
                    await page.keyboard.press("ArrowDown");
                    await page.keyboard.press("ArrowDown");
                    assert.ok((await shadow(shown+' [aria-label="CAS"]')).width>0,"keyboard expands both levels");
                    await page.keyboard.press("Escape");
                    await page.keyboard.press("Escape");
                } finally {
                    await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:false});
                }
            }
            await page.mouse.move(b.x+100,b.y+5,{steps:7});
            await page.waitForTimeout(200);
            await touch("识别",true);
            const selector='.inkCapture[data-scope=region] [aria-label="识别类型"]';
            const until=Date.now()+1800;
            let format;
            do {
                format=await shadow(selector);
                if(!format) await page.waitForTimeout(30);
            } while(!format && Date.now()<until);
            assert.equal(format?.count,11,JSON.stringify({errors,status:await shadow("output")}));
            await page.keyboard.press("Home");
            await page.keyboard.press("Escape");
            await page.mouse.move(b.x+100,b.y+90);
            await page.mouse.move(b.x+100,b.y+4,{steps:7});
            await page.waitForTimeout(260);
            await touch("更多",true);
            const shelf=await shadow(".inkShelf:not([hidden])");
            assert.deepEqual(shelf.actions,["expression","language","settings","export"]);
            await touch("输入原式",true);
            assert.deepEqual((await shadow(".inkEditor:not([hidden])")).visible,
                ["copy","pin","insert","exact","decimal","back"]);
            await page.keyboard.press("Escape");
            await page.mouse.move(b.x+115,b.y+b.height-100,{steps:7});
            await page.waitForTimeout(100);
            await page.mouse.move(b.x+115,b.y+b.height-4,{steps:7});
            await page.waitForTimeout(410);
            assert.equal((await shadow(".inkEdgeTray")).shown,false);
            assert.equal(await tools.getAttribute("data-revealed"),"");
            await frame.getByRole("button",{name:"画笔",exact:true}).hover();
            await frame.getByLabel("笔宽").waitFor({timeout:1800});
            if(process.env.ANNOTATION_EVIDENCE && canvas===paper)
                await page.screenshot({path:path.join(process.env.ANNOTATION_EVIDENCE,"brush.png")});
            await page.mouse.move(b.x+105,b.y+150);
            await page.waitForTimeout(410);
            assert.equal(await tools.getAttribute("data-revealed"),null);
            assert.deepEqual(await canvas.boundingBox(),b);

            await page.mouse.move(b.x+100,b.y+4,{steps:7});
            await page.waitForTimeout(260);
            await touch("更多",true);
            await touch("输入原式",true);
            const editField=async (selector,value)=>{
                const input=await shadow(selector);
                assert.ok(input?.width>0,selector);
                await page.mouse.click(input.x,input.y);
                await page.keyboard.press("ControlOrMeta+a");
                await page.keyboard.type(value);
            };
            const original=".inkEditor > textarea";
            await editField(original,"9/10*15+1/10*7");
            assert.equal(await shadow(".inkSubstitution"),null);
            await editField(original,"3*((9-8*y)^-1)^(1/2)");
            assert.equal((await shadow(".inkSubstitution textarea")).value,"3*((9-8*y)^-1)^(1/2)");
            assert.ok((await shadow('.inkAssignments input[aria-label="y ="]')).width>0);
            await editField('.inkEditor input[type="number"]',"4");
            await editField('.inkAssignments input[aria-label="y ="]',"0.105");
            await touch("小数",true);
            for(let i=0;i<80 && !(await shadow(".inkResults"))?.text.includes("1.0502");i++) await page.waitForTimeout(75);
            assert.ok((await shadow(".inkResults")).text.includes("1.0502"),"substitution pins the decimal result");
            assert.equal((await shadow(original)).value,"3*((9-8*y)^-1)^(1/2)");
            await editField('.inkAssignments input[aria-label="y ="]',"0.5");
            await page.keyboard.press("Enter");
            for(let i=0;i<80 && !(await shadow(".inkResults"))?.text.includes("1.3416");i++) await page.waitForTimeout(75);
            assert.ok((await shadow(".inkResults")).text.includes("1.3416"),"Enter reuses the selected decimal mode");
            await touch("精确值",true);
            for(let i=0;i<80 && !(await shadow(".inkResults .ac-recognition-math"))?.width;i++) await page.waitForTimeout(75);
            assert.ok((await shadow(".inkResults .ac-recognition-math"))?.width>0,"CAS result uses the formula preview");
            const small=(await shadow(".inkEditor")).width;
            await editField(original,"x+y+z+"+"1+".repeat(35)+"2");
            for(const name of ["x","y","z"]) assert.ok((await shadow('.inkAssignments input[aria-label="'+name+' ="]')).width>0);
            assert.equal(await shadow('.inkAssignments input[aria-label="q ="]'),null);
            const wide=await shadow(".inkEditor");
            assert.ok(wide.width>=small && wide.x-wide.width/2>=b.x && wide.x+wide.width/2<=b.x+b.width);
            let separated=false;
            for(let i=0;i<15 && !separated;i++) {
                await page.waitForTimeout(80);
                const rack=await shadow(".inkResults"), popup=await shadow(".inkEdgeTray");
                separated=rack.x-rack.width/2>=popup.x+popup.width/2 || rack.y-rack.height/2>=popup.y+popup.height/2;
            }
            if(process.env.ANNOTATION_EVIDENCE) await page.screenshot({path:path.join(process.env.ANNOTATION_EVIDENCE,
                canvas===paper?"substitution-split.png":"substitution-full.png")});
            assert.ok(separated,JSON.stringify({rack:await shadow(".inkResults"),popup:await shadow(".inkEdgeTray")}));
            await page.keyboard.press("Escape");
            // Clear the test-only cards before continuing the drawing fixture.
            for(let i=0;i<3;i++) {
                const card=await shadow(".inkResults > div");
                await page.mouse.move(card.x,card.y,{steps:5});
                await page.waitForTimeout(120);
                const remove=await shadow('.inkResults > div [aria-label="移除"]');
                await page.mouse.click(remove.x,remove.y);
            }
            await page.mouse.move(b.x+105,b.y+150);
            await page.waitForTimeout(410);
            assert.deepEqual(await canvas.boundingBox(),b);
        };
        assert.equal(await page.locator("#wrap > [data-ma-column]").count(),1);
        assert.equal((await page.locator("#header").boundingBox()).width,1440);
        assert.equal((await paper.boundingBox()).y,70);
        await page.evaluate(()=>window.scrollTo(0,220));
        await page.waitForTimeout(150);
        assert.equal((await paper.boundingBox()).y,70,"below the live progress header");
        await page.evaluate(()=>{
            const footer=document.createElement("footer");
            footer.style.height="56px";
            document.body.append(footer);
            window.scrollTo(0,document.documentElement.scrollHeight);
        });
        await page.waitForTimeout(140);
        assert.equal((await paper.boundingBox()).y,70,"the footer cannot push tools behind the fixed header");
        await page.evaluate(()=>window.scrollTo(0,0));
        await edges(paper);
        await options.locator("#language").selectOption("en");
        await options.getByText("Ink color",{exact:true}).waitFor();
        await page.frames().find(f=>f.url().includes("whiteboard.html")).getByRole("button",{name:"Pen",exact:true}).waitFor();
        assert.ok(await shadow('button[aria-label="Submit"]'));
        await options.locator("#language").selectOption("zh-CN");
        await options.getByText("笔色",{exact:true}).waitFor();
        await options.close();
        await page.frames().find(f=>f.url().includes("whiteboard.html")).getByRole("button",{name:"画笔",exact:true}).waitFor();
        assert.equal(await page.locator("#random").isVisible(),false,"collapse the MA directory only");
        assert.ok(await page.locator(".exampleQuestion").evaluate(el=>el.getBoundingClientRect().right)
            <= (await paper.boundingBox()).x,"lesson is clear of the paper");
        await draw(paper);
        assert.ok(await ink(paper)>10,"paper writes");
        await page.reload();
        await page.locator("[data-annotation-board]").waitFor({state:"attached"});
        paper=await open("paper");
        await page.waitForTimeout(140);
        assert.ok(await ink(paper)>10,"paper restored");
        const layer=await open("page");
        await edges(layer);
        assert.equal(await page.locator("#random").isVisible(),true,"restore directory on page annotation");
        assert.equal(await layer.evaluate(n=>n.width),2880);
        await draw(layer);
        assert.ok(await ink(layer)>10,"overlay writes");
        // Viewport updates can arrive mid-stroke, including the delayed
        // anchor of a previous stroke. The tip must follow the pen until up.
        await page.mouse.move(310,145);
        await page.mouse.down();
        await page.mouse.move(321,152,{steps:4});
        for(const y of [5,12]) {
            await page.evaluate(y=>scrollTo(0,y),y);
            await page.waitForTimeout(160);
        }
        await page.mouse.move(390,165,{steps:16});
        await page.mouse.up();
        assert.ok(await layer.evaluate(node=>{
            const s=node.width/node.getBoundingClientRect().width;
            const data=node.getContext("2d").getImageData(375*s,155*s,16*s,18*s).data;
            for(let i=0;i<data.length;i+=4) if(data[i]>data[i+1]+50 && data[i+3]>60) return true;
            return false;
        }),"viewport changes must not truncate the active stroke");
        await page.evaluate(()=>scrollTo(0,0));
        await page.waitForTimeout(180);
        await page.evaluate(()=>document.querySelector("#answer").textContent="filled");
        await page.waitForTimeout(160);
        assert.ok(await ink(layer)>10,"the same MA question keeps ink when a dropdown label changes");
        await page.mouse.wheel(0,350);
        await page.waitForTimeout(280);
        assert.ok(await page.evaluate(()=>scrollY)>120,"wheel forwarded");
        assert.equal(await ink(layer),0,"ink moves with the page");
        await page.evaluate(()=>scrollTo(0,0));
        await page.waitForTimeout(160);
        assert.ok(await ink(layer)>10,"overlay restored");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(180);
        assert.equal(await page.locator("#wrap").evaluate(el=>el.style.marginLeft),"");
        await page.route("**/review",route=>route.fulfill({contentType:"text/html",
            body:'<!doctype html><style>body{margin:0}#stepsFrame{margin:0 20px}#group{width:732px;margin:auto}</style>'+
                // A previous isolated world can leave the XP element on the page.
                '<div id="annotationcapture-daily-xp" data-retired>XP</div>'+
                '<div id="wrap" style="margin-left:0px"><div id="stepsFrame"><div id="group">'+
                '<div class="step questionWidget">Question</div></div></div></div>'}));
        await page.goto("https://www.mathacademy.com/tasks/1/topics/2/review");
        await page.locator("[data-annotation-board]").waitFor({state:"attached"});
        const edge=()=>page.locator(".questionWidget").evaluate(el=>el.getBoundingClientRect().right);
        const before=await edge();
        const dock=page.locator("#annotationcapture-daily-xp");
        assert.equal(await dock.getAttribute("data-retired"),null,"replace the stale dock in a fresh isolated world");
        await dock.locator("#board").waitFor({timeout:5000});
        assert.equal(await dock.locator("button").count(),2);
        async function openFromDock() {
            await dock.locator("#board").click();
            await page.locator("#wrap > [data-ma-column]").waitFor({timeout:5000});
            for(let i=0;i<120;i++) {
                if(await shadow("section:not([hidden],[inert])")) return;
                await page.waitForTimeout(200);
            }
            assert.fail("Whiteboard stayed locked after opening");
        }
        await openFromDock();
        paper=await open("paper");
        const start=(await paper.boundingBox()).x;
        assert.ok(before>start && await edge()<=start,"review without #content moves clear of the paper");
        await page.setViewportSize({width:718,height:722});
        await page.locator("[data-ma-narrow]").waitFor({state:"attached",timeout:3000});
        assert.ok((await page.locator("#wrap").boundingBox()).height <= (await paper.boundingBox()).y+1);
        assert.ok(await edge()<=718);
        await page.evaluate(()=>{
            const question=document.querySelector(".questionWidget");
            const previous=document.createElement("div"),after=document.createElement("div");
            previous.style.height="3800px";after.style.height="1100px";
            question.before(previous);question.after(after);
            document.querySelector("#group").style.minWidth="732px";
            scrollTo(0,scrollY+question.getBoundingClientRect().top-86);
        });
        await page.setViewportSize({width:515,height:697});
        await page.waitForFunction(()=>document.querySelector("#group").clientWidth<515);
        const visibleQuestion=()=>page.locator(".questionWidget").evaluate(el=>{
            const rect=el.getBoundingClientRect();
            return {y:Math.round(rect.y),native:scrollY>3000,width:document.documentElement.scrollWidth};
        });
        assert.deepEqual(await visibleQuestion(),{y:86,native:true,width:515});
        await open("page");
        assert.equal((await visibleQuestion()).y,86);
        paper=await open("paper");
        assert.deepEqual(await visibleQuestion(),{y:86,native:true,width:515});
        // A narrow assessment uses a fixed bottom paper pane. A real tap on
        // its top handle must reveal controls without activating a tool at
        // the same position when the tray appears.
        const narrowBox=await paper.boundingBox();
        await page.mouse.move(narrowBox.x+150,narrowBox.y+100);
        await page.waitForTimeout(240);
        assert.equal((await shadow(".inkEdgeTray")).shown,false);
        await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:1});
        try {
            const tab=await shadow('.inkEdgeTab[data-edge=top]');
            await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:tab.x-7,y:narrowBox.y+10}]});
            await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
            await page.waitForTimeout(260);
            assert.equal((await shadow("section")).hidden,false,"narrow touch handle must not close the board");
            assert.equal((await shadow(".inkEdgeTray")).shown,true,"narrow touch handle reveals the toolbar");
        } finally {
            await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:false});
        }
        // A visible cross-origin editor can stop receiving animation frames
        // during viewport emulation or compositor occlusion. Its message port
        // remains responsive. Restoring the board must not depend on a frame.
        await draw(paper);
        const beforeStall=await ink(paper);
        assert.ok(beforeStall>0);
        const narrowFrame=await (await paper.elementHandle()).ownerFrame();
        await open("page");
        await narrowFrame.evaluate(()=>{
            const original=window.requestAnimationFrame.bind(window);
            const cancel=window.cancelAnimationFrame.bind(window);
            const pending=new Map();
            let id=0;
            window.requestAnimationFrame=callback=>{
                const key=--id;
                pending.set(key,callback);
                return key;
            };
            window.cancelAnimationFrame=key=>key<0?pending.delete(key):cancel(key);
            window.__resumeEditorFrames=()=>{
                window.requestAnimationFrame=original;
                window.cancelAnimationFrame=cancel;
                for(const callback of pending.values()) original(callback);
                pending.clear();
            };
        });
        try {
            paper=await open("paper");
            assert.equal(await narrowFrame.evaluate(()=>document.hidden),false);
            await page.waitForTimeout(10500);
            assert.equal((await shadow("section")).hidden,false,"a stalled compositor must not close the restored board");
            assert.deepEqual(await visibleQuestion(),{y:86,native:true,width:515});
            assert.equal(await ink(paper),beforeStall,"the restored ink is painted even without animation frames");
        } finally {
            await narrowFrame.evaluate(()=>window.__resumeEditorFrames()).catch(()=>{});
        }
        await page.setViewportSize({width:1440,height:890});
        await page.locator("[data-ma-column]").waitFor({state:"attached",timeout:3000});
        await open("page");
        assert.equal(await edge(),before,"review centers again in full-page mode");
        assert.equal(await page.locator("#wrap").evaluate(el=>el.style.marginLeft),"0px");
        await page.keyboard.press("Escape");
        await page.route("**/diagnostics/3",route=>route.fulfill({contentType:"text/html",body:
            '<!doctype html><style>body{margin:0}#wrap{display:none;width:1080px}#layer{position:absolute;z-index:20;left:0;top:0;width:100%;height:100%;text-align:center}'+
            '#layer table{display:inline-table}#progressBarFrame{position:relative;height:11px;background:#abc;margin-top:43px;margin-bottom:40px}'+
            '.questionWidget{width:730px;min-height:400px;text-align:left}#exitButton{position:absolute;right:0;top:0;width:42px;height:42px}</style>'+
            '<div id="wrap"><main id="content">Hidden course</main></div><div id="layer"><button id="exitButton">Exit</button><table><tr><td>'+
            '<div id="progressBarFrame"><div id="progressBar"></div></div><div class="questionWidget">Diagnostic question</div></td></tr></table></div>'}));
        await page.goto("https://www.mathacademy.com/tasks/1/diagnostics/3");
        await page.locator("[data-annotation-board]").waitFor({state:"attached"});
        const initialQuestionBox=await page.locator(".questionWidget").boundingBox();
        const diagnostic=await open("paper");
        const diagBox=await diagnostic.boundingBox();
        const questionBox=await page.locator(".questionWidget").boundingBox();
        const progressBox=await page.locator("#progressBarFrame").boundingBox();
        assert.ok(questionBox.x+questionBox.width<=diagBox.x,"diagnostic question moves into the left column");
        assert.ok(progressBox.x+progressBox.width>diagBox.x && progressBox.y+progressBox.height<=diagBox.y,"native diagnostic progress spans both columns");
        assert.ok(questionBox.y>=initialQuestionBox.y-1 && questionBox.y>=progressBox.y+progressBox.height+6,"progress stays in flow without covering the first question line");
        assert.equal(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.hasAttribute("data-annotation-board"),{x:diagBox.x+80,y:diagBox.y+100}),true);
        await draw(diagnostic);
        assert.ok(await ink(diagnostic)>10);
        await open("page");
        assert.equal(await page.locator("#layer").evaluate(el=>el.style.width),"");
        assert.equal(await page.locator("#progressBarFrame").evaluate(el=>el.style.position),"");
        assert.equal(await page.locator("#wrap").isVisible(),false);
        await page.keyboard.press("Escape");
        await page.route("**/diagnostics/3/analysis",route=>route.fulfill({contentType:"text/html",body:
            '<!doctype html><style>body{margin:0}#wrap{width:1120px;margin:auto;position:relative}#header{height:51px;position:fixed;top:0;width:100%}#content{margin:70px 20px 0}</style>'+
            '<div id="wrap"><div id="header">Diagnostic analysis</div><main id="content">Completed</main></div>'}));
        await page.goto("https://www.mathacademy.com/tasks/1/diagnostics/3/analysis");
        await page.locator("[data-annotation-board]").waitFor({state:"attached"});
        await page.evaluate(()=>{
            window.editorOffers=[];
            addEventListener("message",event=>{
                if(event.data?.type==="annotation-whiteboard:ready-to-connect") window.editorOffers.push(Object.keys(event.data));
            });
        });
        const analysisPaper=await open("paper");
        await draw(analysisPaper);
        assert.ok(await ink(analysisPaper)>10,"non-answer analysis page supports normal annotation");
        await open("page");
        assert.deepEqual(await page.evaluate(()=>window.editorOffers),[["type"],["type"]],"child readiness does not reveal the private capability ticket");
        await page.keyboard.press("Escape");
        await page.goto("https://www.mathacademy.com/tasks/1/topics/2/review");
        await page.locator("[data-annotation-board]").waitFor({state:"attached"});
        await page.evaluate(()=>{
            window.scrollTo(0,0);
            const content=document.querySelector("#stepsFrame");
            content.id="content";
            content.style.paddingTop="90px";
            content.innerHTML='<div style="width:1000px"><div id="course" style="width:350px;float:left">'+
                '<div class="sidebarFrame"><a id="courseName">Course</a></div></div>'+
                '<div id="taskAnswersFrame" hidden></div>'+
                '<div style="width:750px;margin-left:390px"><button id="task-1">Start</button></div>'+
                '<div style="width:750px;margin-left:390px"><a id="task-2" href="#older">History</a></div></div>';
            document.querySelector("#task-1").onclick=e=>{e.target.dataset.visited="true";};
            for(const [height,parent] of [[51,document.body],[46,document.getElementById("wrap")]]) {
                const layer=document.createElement("div");
                layer.style.cssText="position:fixed;left:0;top:0;z-index:10;width:100%;height:"+height+"px";
                parent.prepend(layer);
            }
        });
        const task=page.locator("#task-1");
        const originalX=(await task.boundingBox()).x;
        const dashboard=await open("paper");
        const bounds=await dashboard.boundingBox();
        assert.equal(bounds.y,51,"navigation background must not cover the top tools");
        assert.equal(await page.locator("#course").isVisible(),false);
        for(const selector of ["#task-1","#task-2"]) {
            const box=await page.locator(selector).boundingBox();
            assert.ok(box && box.x<originalX && box.x+box.width<bounds.x,"keep current and historical tasks on the left");
        }
        await task.click({timeout:2500});
        assert.equal(await task.getAttribute("data-visited"),"true");
        await page.mouse.move(bounds.x+125,bounds.y+100);
        await page.mouse.move(bounds.x+125,bounds.y+6,{steps:8});
        await page.waitForTimeout(250);
        assert.equal((await shadow(".inkEdgeTray")).shown,true);
        await dashboard.focus();
        await page.keyboard.press("Escape");
        await page.waitForFunction(()=>!document.querySelector("[data-ma-column]"),null,{timeout:3000});
        assert.equal((await task.boundingBox()).x,originalX);
        assert.equal(await page.locator("#course").isVisible(),true);
        await page.evaluate(()=>{document.body.dataset.preserved="learner";});
        // An unpacked command-line-only install disappears on runtime.reload.
        // Exercise the actual install hook on a live tab without its host.
        const settings=await browser.newPage();
        await settings.goto("chrome-extension://gdejildelbenfhefjohighebigmnmame/options.html");
        await settings.evaluate(async()=>{
            const {restoreAcademyDock}=await import("./whiteboard-worker.mjs");
            const [tab]=await chrome.tabs.query({url:"https://www.mathacademy.com/*"});
            await chrome.tabs.sendMessage(tab.id,{board:"dispose"},{frameId:0});
            await restoreAcademyDock(tab);
            await restoreAcademyDock(tab);
        });
        await settings.close();
        await page.bringToFront();
        await dock.locator("#board").waitFor({timeout:8000});
        await page.waitForFunction(()=>document.querySelectorAll("[data-annotation-board]").length===1);
        assert.equal(await page.locator("body").getAttribute("data-preserved"),"learner");
        await openFromDock();
        await page.locator("#task-1").focus();
        await page.keyboard.press("Alt+w");
        for(let i=0;i<50 && !(await shadow("iframe.page:not([hidden])"))?.width;i++) await page.waitForTimeout(100);
        assert.ok((await shadow("iframe.page:not([hidden])"))?.width>1000,"MA uses Alt+W directly");
        assert.deepEqual(errors,[]);
        console.log("Browser whiteboard passed: isolated frame, real pointer input, local restore, scrolling, teardown");
    } finally {await dispose();}
})().then(()=>{
    // The product-release browser check includes native MA interaction and unadapted sites.
    require("node:child_process").execFileSync(process.execPath,[path.join(__dirname,"academy-page-interaction-acceptance.cjs")],{stdio:"inherit"});
    require("node:child_process").execFileSync(process.execPath,[path.join(__dirname,"academy-choice-shortcuts-acceptance.cjs")],{stdio:"inherit"});
    require("node:child_process").execFileSync(process.execPath,[path.join(__dirname,"academy-statement-acceptance.cjs")],{stdio:"inherit"});
    require("node:child_process").execFileSync(process.execPath,[path.join(__dirname,"browser-generic-acceptance.cjs")],{stdio:"inherit"});
}).catch(error=>{console.error(error);process.exitCode=1;});
