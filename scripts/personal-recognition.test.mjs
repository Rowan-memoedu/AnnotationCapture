import assert from "node:assert/strict";
import test from "node:test";
import {personalRecognize} from "../src/browser/personal-recognition.js";
import {validateEndpoint} from "../browser/board-provider-vault.mjs";

test("personal endpoint validation rejects credential and non-HTTPS remote URLs",()=>{
    assert.equal(validateEndpoint("https://api.example.com/v1/"),"https://api.example.com/v1");
    assert.equal(validateEndpoint("http://127.0.0.1:8080/v1"),"http://127.0.0.1:8080/v1");
    for (const url of ["http://api.example.com","https://key@api.example.com","https://api.example.com?a=b"])
        assert.throws(()=>validateEndpoint(url));
});

test("compatible SDK uses only the chosen host, returns independent formulas and validates field targets",async()=>{
    const oldFetch=globalThis.fetch;
    let requests=[];
    globalThis.fetch=async(input,init)=>{
        const request=new Request(input,init);
        requests.push({url:request.url,headers:request.headers,payload:await request.json(),redirect:request.redirect});
        const fields=requests.length===2;
        const content=fields?{status:"ready",answers:[{id:"wrong",value:"1"}]}:
            {latex:"x+2\n3+7",formulas:["x+2","3+7"]};
        return Response.json({id:"id",object:"chat.completion",created:0,model:"test",
            choices:[{index:0,message:{role:"assistant",content:JSON.stringify(content)},finish_reason:"stop"}],
            usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}});
    };
    try {
        const config={provider:"compatible",endpoint:"https://fixture.example/v1",model:"test",apiKey:"fixture-only"};
        const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
        const result=await personalRecognize(config,"recognize",{png,outputFormat:"latex",multipleFormulas:true});
        assert.deepEqual(result.formulas,["x+2","3+7"]);
        assert.equal(requests[0].url,"https://fixture.example/v1/chat/completions");
        assert.equal(requests[0].headers.get("authorization"),"Bearer fixture-only");
        assert.equal(requests[0].redirect,"error");
        assert.ok(JSON.stringify(requests[0].payload).includes("data:image/png;base64,"));
        await assert.rejects(personalRecognize(config,"answer-fields",{png,context:{fields:[{id:"correct"}]}}),/Personal API/);
        assert.equal(requests.length,2);
    } finally {globalThis.fetch=oldFetch;}
});
