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

test("compact OCR validates the same image, ordering, calculation and field constraints",async()=>{
    const oldFetch=globalThis.fetch;
    const config={provider:"deepseek",endpoint:"https://api.deepseek.com/v1",model:"deepseek-flash",apiKey:"fixture"};
    const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
    let reply,finish="stop",sent;
    globalThis.fetch=async(input,init)=>{
        sent=await new Request(input,init).json();
        return Response.json({id:"id",object:"chat.completion",created:0,model:"test",
            choices:[{index:0,message:{role:"assistant",content:typeof reply==="string"?reply:JSON.stringify(reply)},finish_reason:finish}]});
    };
    const read=(value,outputFormat="latex")=>{
        reply=value;
        return personalRecognize(config,"recognize",{png,outputFormat,multipleFormulas:true});
    };
    const fields=(value,includeCalculation=false)=>{
        reply=value;
        return personalRecognize(config,"answer-fields",{png,includeCalculation,
            context:{fields:[{id:"s1"},{id:"s2",options:["a","b"]}],targetIds:["s2"]}});
    };
    try {
        assert.deepEqual((await read({f:"x+X"})).formulas,["x+X"]);
        assert.equal(sent.messages[1].content[1].image_url.url,png);
        assert.deepEqual(sent.thinking,{type:"disabled"});
        await assert.rejects(read("UNREADABLE"),/Personal API/);
        assert.deepEqual((await read({f:[{latex:"b-1",conditions:["b=8"]},"7"]})).formulas,
            ["\\begin{gathered}b-1\\\\b=8\\end{gathered}","7"]);
        for(const bad of ["bad",["UNREADABLE"],[42],Array(9).fill("a=1")])
            await assert.rejects(read({f:[{latex:"x",conditions:bad}]}),/Personal API/);
        assert.equal(sent.response_format.type,"json_object");
        assert.equal((await read({f:["1,2","3","3"]})).latex,"1,2\n3\n3");
        const src=["\\sqrt{2}","7"];
        assert.deepEqual((await read({f:["sqrt(2)","7"],sourceFormulas:src},"calculator")).sourceFormulas,src);
        assert.equal(sent.response_format.type,"json_object");
        await assert.rejects(read({f:["2","3"],sourceFormulas:["2"]},"calculator"),/Personal API/);
        for(const value of [{f:"7",latex:"9"},{f:[]},{f:["x","UNREADABLE"]},{f:[5]},{f:Array(13).fill("1")}])
            await assert.rejects(read(value),/Personal API/);
        assert.deepEqual((await fields({a:[["s2","b"]]})).answers,[{id:"s2",value:"b"}]);
        for(const a of [[["s1","b"]],[["s2","b"],["s2","b"]],[["s2","c"]],[["s2","a","bad"]]])
            await assert.rejects(fields({a}),/Personal API/);
        finish="length";
        await assert.rejects(read({f:"1"}),/Personal API/);
    } finally {globalThis.fetch=oldFetch;}
});
