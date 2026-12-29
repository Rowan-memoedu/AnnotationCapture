const assert=require("node:assert/strict");
const http=require("node:http");
const {openTestBoard}=require("./acceptance-whiteboard.cjs");

(async()=>{
    const requests=[];
    const api=http.createServer(async(req,res)=>{
        let body="";
        for await(const chunk of req)body+=chunk;
        requests.push({path:req.url,auth:req.headers.authorization,body:JSON.parse(body)});
        res.writeHead(200,{"Content-Type":"application/json"});
        res.end(JSON.stringify({id:"fixture",object:"chat.completion",created:0,model:"vision-test",
            choices:[{index:0,message:{role:"assistant",content:'{"latex":"2+3","formulas":["2+3"]}'},finish_reason:"stop"}],
            usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}));
    });
    await new Promise(resolve=>api.listen(0,"127.0.0.1",resolve));
    const {browser,dispose}=await openTestBoard({width:1200,height:850},{fixtureHosts:["http://127.0.0.1/*"]});
    try {
        const options=await browser.newPage();
        await options.goto("chrome-extension://gdejildelbenfhefjohighebigmnmame/options.html");
        await options.waitForFunction(()=>document.querySelector("#api-endpoint").value.startsWith("https://api.deepseek.com"));
        await options.locator("#api-mode").selectOption("personal");
        await options.locator("#api-provider").evaluate(e=>e.tomselect.setValue("compatible"));
        const endpoint="http://127.0.0.1:"+api.address().port+"/v1";
        await options.locator("#api-endpoint").fill(endpoint);
        await options.locator("#api-model").fill("vision-test");
        await options.locator("#api-key").fill("fixture-private-only");
        // Isolated browser profile. Request precisely the loopback API host.
        // The isolated fixture manifest grants only the loopback host.
        await options.locator("#api-save").click();
        await options.locator("#api-key").waitFor();
        await options.waitForFunction(()=>document.querySelector("#api-key").value==="" &&
            document.querySelector("#api-key").placeholder.includes("••"),null,{timeout:8000}).catch(async error=>{
            throw Error(await options.locator("#api-status").innerText(),{cause:error});
        });
        const state=await options.evaluate(async()=>{
            const result=await chrome.runtime.sendMessage({scope:"whiteboard",action:"personal-status"});
            return result.result;
        });
        assert.equal(state.mode,"personal");
        assert.equal(state.profiles.compatible.hasKey,true);
        assert.ok(!JSON.stringify(state).includes("fixture-private-only"));
        const vault=await options.evaluate(async()=>{
            const {record}=await import(chrome.runtime.getURL("board-store.mjs"));
            const data=await record("accounts","personal-provider");
            return {extractable:data.key.extractable,encrypted:data.profiles.compatible.cipher instanceof ArrayBuffer,
                plaintext:JSON.stringify(data).includes("fixture-private-only")};
        });
        assert.deepEqual(vault,{extractable:false,encrypted:true,plaintext:false});
        const started=performance.now();
        await options.locator("#api-test").click();
        await options.waitForFunction(()=>document.querySelector("#api-status").textContent.includes("2+3"),null,{timeout:12000});
        const responseMs=Math.round(performance.now()-started);
        console.log("Personal API fixture round trip (click through render):",responseMs,"ms");
        assert.equal(requests.length,1);
        assert.equal(requests[0].auth,"Bearer fixture-private-only");
        assert.equal(requests[0].path,"/v1/chat/completions");
        const page=browser.pages()[0];
        await page.route("https://memoedu.github.io/GraspMemoEdu-Pages/**",route=>route.fulfill({contentType:"text/html",body:"<main>Fixture</main>"}));
        await page.goto("https://memoedu.github.io/GraspMemoEdu-Pages/");
        await page.bringToFront();
        const response=await page.evaluate(async()=>{
            const canvas=document.createElement("canvas");
            canvas.width=100;canvas.height=40;
            const ctx=canvas.getContext("2d");ctx.fillText("2+3",3,20);
            return chrome.runtime.sendMessage("gdejildelbenfhefjohighebigmnmame",{board:1,personalRecognition:{
                png:canvas.toDataURL(),outputFormat:"latex",multipleFormulas:true}});
        });
        assert.equal(response.personal,true);
        assert.equal(response.data?.latex,"2+3",JSON.stringify(response));
        assert.ok(!JSON.stringify(response).includes("fixture-private-only"));
        await options.bringToFront();
        await options.locator("#api-remove").click();
        await options.waitForFunction(()=>document.querySelector("#api-mode").value==="shared");
        assert.equal(requests.length,2);
        console.log("PASS encrypted settings, tested provider, trusted website reuse, key removal");
    } finally {await dispose();await new Promise(resolve=>api.close(resolve));}
})().catch(e=>{console.error(e);process.exitCode=1;});
