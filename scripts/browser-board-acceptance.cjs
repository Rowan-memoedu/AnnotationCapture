const { chromium } = require("./acceptance-chromium.cjs");
const assert=require("node:assert/strict");
const path=require("node:path");
const extension=path.join(require("./artifacts.cjs"),"browser");
(async()=>{
    const browser=await chromium.launchPersistentContext("",{headless:true,channel:"chromium",
        executablePath:process.env.ANNOTATION_TEST_BROWSER || undefined,
        viewport:{width:1440,height:890},
        args:["--disable-extensions-except="+extension,"--load-extension="+extension]});
    try {
        const worker=browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker",{timeout:10000});
        assert.match(worker.url(),/gdejildelbenfhefjohighebigmnmame/);
        const options=await browser.newPage();
        await options.goto("chrome-extension://gdejildelbenfhefjohighebigmnmame/options.html");
        await options.getByText("笔色",{exact:true}).waitFor({state:"attached",timeout:5000});
        assert.equal(await options.locator("#version").innerText(),"v"+require("../browser/manifest.json").version);
        await options.close();
        const page=browser.pages()[0];
        const errors=[];
        page.on("pageerror",error=>errors.push(error.message));
        page.on("console",item=>{if(item.type()==="error") console.warn(item.text().slice(0,160));});
        await page.route("https://www.mathacademy.com/learn",route=>route.fulfill({contentType:"text/html",
            body:'<!doctype html><style>#wrap{width:1120px;margin:auto}p{height:180px}</style><div id="wrap"><main id="content">'+
                '<div id="random"><div class="sidebarFrame"><span id="topicName">Topic</span></div></div><div><div class="exampleQuestion">'+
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
            const frame=page.frames().find(child=>child.url().includes("whiteboard.html") && child.name()===mode) ||
                page.frames().filter(child=>child.url().includes("whiteboard.html")).at(-1);
            const canvas=frame.locator("#board");
            await canvas.waitFor({timeout:5000});
            return canvas;
        };
        const draw=async canvas=>{
            const b=await canvas.boundingBox();
            assert.ok(b.width>280);
            await page.mouse.move(b.x+70,b.y+76);
            await page.mouse.down();
            await page.mouse.move(b.x+150,b.y+85,{steps:17});
            await page.mouse.up();
            await page.waitForTimeout(220);
        };
        const ink=canvas=>canvas.evaluate(node=>{
            const data=node.getContext("2d").getImageData(0,0,node.width,node.height).data;
            let red=0;
            for(let i=0;i<data.length;i+=4) if(data[i]>data[i+1]+50 && data[i+3]>60) red++;
            return red;
        });
        let paper=await open("paper");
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
        assert.equal(await page.locator("#random").isVisible(),true,"restore directory on page annotation");
        assert.equal(await layer.evaluate(n=>n.width),2880);
        await draw(layer);
        assert.ok(await ink(layer)>10,"overlay writes");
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
                '<div id="wrap" style="margin-left:0px"><div id="stepsFrame"><div id="group">'+
                '<div class="step questionWidget">Question</div></div></div></div>'}));
        await page.goto("https://www.mathacademy.com/tasks/1/topics/2/review");
        await page.locator("[data-annotation-board]").waitFor({state:"attached"});
        const edge=()=>page.locator(".questionWidget").evaluate(el=>el.getBoundingClientRect().right);
        const before=await edge();
        paper=await open("paper");
        const start=(await paper.boundingBox()).x;
        assert.ok(before>start && await edge()<=start,"review without #content moves clear of the paper");
        await open("page");
        assert.equal(await edge(),before,"review centers again in full-page mode");
        assert.equal(await page.locator("#wrap").evaluate(el=>el.style.marginLeft),"0px");
        await page.keyboard.press("Escape");
        assert.deepEqual(errors,[]);
        console.log("Browser whiteboard passed: isolated frame, real pointer input, local restore, scrolling, teardown");
    } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
