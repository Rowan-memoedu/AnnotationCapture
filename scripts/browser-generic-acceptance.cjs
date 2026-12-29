const assert=require("node:assert/strict");
const {openTestBoard}=require("./acceptance-whiteboard.cjs");

(async()=>{
    const {browser,dispose}=await openTestBoard({width:1200,height:800},{fixtureHosts:["http://example.test/*","https://example.test/*"]});
    try {
        const page=browser.pages()[0];
        const options=await browser.newPage();
        await options.goto("chrome-extension://gdejildelbenfhefjohighebigmnmame/options.html");
        await options.evaluate(()=>chrome.storage.local.set({whiteboardLanguage:"zh-CN"}));
        const errors=[];
        page.on("pageerror",error=>errors.push(error.message));
        const document='<!doctype html><style>body{margin:0}#app{position:fixed;inset:0;overflow:auto}#right{float:right}p{height:120px}</style>'+
            '<main id="app"><button id="right">Site control</button><h1>Unadapted SPA</h1>'+Array.from({length:16},(_,i)=>`<p>Paragraph ${i}</p>`).join("")+'</main>';
        await page.route("http://example.test/**",route=>route.fulfill({contentType:"text/html",body:document}));
        await page.route("https://example.test/**",route=>route.fulfill({contentType:"text/html",body:document,
            headers:{"Content-Security-Policy":"default-src 'none'; frame-src 'none'; style-src 'unsafe-inline'"}}));
        await page.goto("http://example.test/tasks/12/reading");
        await page.bringToFront();
        assert.equal(await page.evaluate(()=>isSecureContext),false);
        const open=(mode,until=null)=>options.evaluate(async({mode,until})=>{
            const {openBoard}=await import("./whiteboard-worker.mjs");
            const [tab]=await chrome.tabs.query({url:["http://example.test/*","https://example.test/*"]});
            return openBoard(tab,mode,until??undefined);
        },{mode,until});
        const canvas=async mode=>{
            // Playwright selectors do not pierce closed shadow roots. Locate
            // the existing extension frame by its document instead.
            for(let i=0;i<100;i++) {
                for(const frame of page.frames().filter(f=>f.url().includes("whiteboard.html"))) {
                    const element=await frame.frameElement();
                    if(await element.evaluate((node,mode)=>!node.hidden && node.classList.contains(mode) && node.style.visibility==="visible",mode)) {
                        const board=frame.locator("#board");
                        await board.waitFor({timeout:5000});
                        return board;
                    }
                }
                await page.waitForTimeout(50);
            }
            throw Error("No visible "+mode+" editor");
        };
        const draw=async board=>{
            const box=await board.boundingBox();
            await page.mouse.move(box.x+75,box.y+120);
            await page.mouse.down();
            await page.mouse.move(box.x+155,box.y+155,{steps:12});
            await page.mouse.up();
            await page.waitForTimeout(450);
        };
        const ink=board=>board.evaluate(node=>{
            const data=node.getContext("2d").getImageData(0,0,node.width,node.height).data;
            return data.some((red,i)=>i%4===0 && red>data[i+1]+50 && data[i+3]>60);
        });
        assert.equal(await open("page",Date.now()-1),false,"expired native shortcut");
        assert.equal(await page.locator("[data-annotation-board]").count(),0);
        await options.evaluate(async()=>{
            const [tab]=await chrome.tabs.query({url:"http://example.test/*"});
            await chrome.scripting.executeScript({target:{tabId:tab.id},files:["page-shortcut.js"]});
        });
        assert.equal(await page.locator("[data-annotation-board]").count(),0,"global keyboard listener is lightweight");
        await page.locator("#right").focus();
        await page.keyboard.press("Alt+w");
        let overlay=await canvas("page");
        await overlay.focus();
        await page.keyboard.press("Escape");
        assert.equal(await open("paper"),true);
        let paper=await canvas("paper");
        const pane=await paper.boundingBox();
        assert.ok((await page.locator("#right").boundingBox()).x+50<pane.x,"fixed site control remains accessible beside the board");
        await page.locator("#right").click();
        await draw(paper);
        assert.ok(await ink(paper));
        await paper.focus();
        await page.keyboard.press("Escape");
        await page.waitForFunction(()=>document.querySelector("#app").style.width==="");
        assert.equal(await page.locator("#app").evaluate(el=>el.getBoundingClientRect().width),1200);
        await page.locator("#right").focus();
        await page.keyboard.press("Alt+w");
        overlay=await canvas("page");
        assert.equal(Math.round((await overlay.boundingBox()).width),1200);
        await draw(overlay);
        assert.ok(await ink(overlay));
        await overlay.focus();
        await page.keyboard.press("Escape");
        const deadline=Date.now()+3000;
        assert.equal(await open("page",deadline),true,"native shortcut dispatches to an unadapted page");
        overlay=await canvas("page");
        await overlay.focus();
        await page.keyboard.press("Escape");
        await page.reload();
        assert.equal(await open("paper"),true);
        paper=await canvas("paper");
        assert.ok(await ink(paper),"ordinary /tasks/ path restores its own draft after reload");
        await page.setViewportSize({width:640,height:800});
        await page.waitForFunction(()=>document.querySelector("[data-annotation-board]").hasAttribute("data-generic-narrow"));
        assert.ok((await paper.boundingBox()).y>=400);
        await page.setViewportSize({width:1200,height:800});
        await page.goto("https://example.test/restrictive");
        assert.equal(await open("page"),true,"site CSP does not block the extension editor");
        overlay=await canvas("page");
        await draw(overlay);
        assert.ok(await ink(overlay));
        await page.waitForFunction(()=>document.querySelector("[data-annotation-board]").hasAttribute("data-ink-text-icons"));
        await overlay.focus();
        await page.keyboard.press("Escape");
        assert.equal(await open("paper"),true);
        paper=await canvas("paper");
        await draw(paper);
        assert.ok(await ink(paper));
        assert.deepEqual(errors,[]);
        console.log("Generic whiteboard passed: insecure HTTP, strict CSP, fixed app shell, narrow view, Alt+W, native route, and persisted ink");
    } finally {await dispose();}
})().catch(error=>{console.error(error);process.exitCode=1;});
