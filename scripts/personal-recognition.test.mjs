import assert from "node:assert/strict";
import test from "node:test";
import {personalRecognize} from "../src/browser/personal-recognition.js";
import {validateEndpoint} from "../browser/board-provider-vault.mjs";
import {matchPersonalChoice} from "../src/browser/choice-content.js";
import {markedStatements,statementOption} from "../src/browser/statement-choice.js";
import {normalizeChoiceInk,choiceNeedsComponentReview} from "../src/browser/choice-ink.js";
import {singleInkBounds,confirmIsolatedGlyph} from "../src/browser/isolated-ink-review.js";
import {calculateSelectedFormula} from "./build-inputs/calculator/calculator-engine.js";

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

test("personal choice OCR returns independent ink and locally matches option content",async()=>{
    const oldFetch=globalThis.fetch;
    const config={provider:"deepseek",endpoint:"https://api.deepseek.com/v1",model:"test",apiKey:"fixture"};
    const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
    let sent;
    globalThis.fetch=async(input,init)=>{
        sent=await new Request(input,init).json();
        return Response.json({id:"id",object:"chat.completion",created:0,model:"test",
            choices:[{index:0,message:{role:"assistant",content:JSON.stringify({ink:["2(x+3)"]})},finish_reason:"stop"}]});
    };
    const field={id:"s1",format:"choice",current:"",options:["a","b","c"],optionLabels:["$2x+6$","$2x+3$","$x+6$"]};
    const calculate=async (expression,decimalPlaces,cas)=>(await calculateSelectedFormula({expression,decimalPlaces,cas,exact:true})).text;
    // Label entry is secondary and only allowed as a standalone token.
    const explicit=(field,value)=>field.options.includes(value.toLowerCase())?value.toLowerCase():undefined;
    try {
        const transcription=await personalRecognize(config,"answer-fields",{png,context:{question:"[[s1]]",fields:[field],targetIds:["s1"]}});
        assert.equal(transcription.status,"transcribed");
        assert.deepEqual(transcription.ink,["2(x+3)"]);
        assert.ok(!JSON.stringify(sent).includes("2x+6"));
        assert.equal(await matchPersonalChoice(field,transcription,calculate,explicit),"a");
        await personalRecognize(config,"answer-fields",{png,reviewPng:png,choiceReviewLayout:"components",
            context:{question:"[[s1]]",fields:[field],targetIds:["s1"]}});
        assert.match(JSON.stringify(sent),/lower panels are magnified components/);
        assert.ok(!JSON.stringify(sent).includes("2x+6"));
        const contextual=await personalRecognize(config,"answer-fields",{png,includeReadings:true,
            context:{question:"Choose the equivalent expression. [[s1]]",fields:[field],targetIds:["s1"]}});
        assert.deepEqual(contextual.ink,["2(x+3)"]);
        assert.deepEqual(contextual.review.ink,["2(x+3)"]);
        assert.match(JSON.stringify(sent),/notation vocabulary only/);
        assert.match(JSON.stringify(sent),/2x\+6/);
        const check=(optionLabels,ink,more={})=>matchPersonalChoice({...field,optionLabels},{ink:[ink],...more},calculate,explicit);
        assert.equal(await check(["$s^{3/4}$","$3s/4$","$42$"],"s^{(3/4)}"),"a");
        assert.equal(await check(["$1/3$","$1/2$","$2/3$"],"0.5"),"b");
        assert.equal(await check(["$\\tfrac13$","$\\dfrac12$","$\\frac23$"],"0.5"),"b");
        assert.equal(await check(["$h(t)=2t+3$","$h(t)=\\dfrac52t+3$","$h(t)=2.5t-3$"],"h(t)=2.5t+3"),"b");
        assert.equal(await check(["$h(t)=2t+3$","$h(t)=\\dfrac52t+3$","$h(t)=2.5t-3$"],"h(t)=\\frac{5t+6}{2}"),"b");
        assert.equal(await check(["$1$","$2$","$3$"],"\\frac{x}{x}"),undefined);
        assert.equal(await check(["$30\\:\\mathrm{cm}$","45 cm","50 cm"],"45"),"b");
        assert.equal(await check(["30 cm","45 cm","50 cm"],"45 CM"),"b");
        assert.equal(await check(["30 cm","45 cm","50 cm"],"45 ft"),undefined);
        assert.equal(await check(["30 cm","45 cm","50 cm"],"45 im"),undefined);
        assert.equal(await check(["45 cm","45 ft","50 cm"],"45"),undefined);
        assert.equal(await check(["45 cm","45 ft","50 cm"],"45 ft"),"b");
        assert.equal(await check(["45 cm","45.0 cm","50 cm"],"45"),undefined);
        assert.equal(await check(["$45 m$","$30 m$","$50 m$"],"45"),undefined);
        assert.equal(await check(["$45m$","$30m$","$50m$"],"45"),undefined);
        const area=["$12\\:\\textrm{cm}^2$","$15\\,\\mathrm{cm}^{2}$","21 cm²"];
        const volume=["$12\\:\\textrm{ft}^3$","$15\\,\\text{ft}^{3}$","21 ft³"];
        const constants=["$\\frac{5\\pi}{3} ft$","$\\frac{7\\pi}{3} ft$","$\\sqrt{3} ft$"];
        for(const [labels,ink,expected] of [
            [area,"15","b"],[area,"15 cm²","b"],[area,"15\\textrm{cm}^{2}","b"],
            [area,"15 cm",undefined],[area,"15 cm³",undefined],[area,"15 ft²",undefined],
            [volume,"15","b"],[volume,"15 ft^3","b"],[volume,"15 ft²",undefined],
            [constants,"\\frac{7\\pi}{3}","b"],[constants,"7π/3","b"],[constants,"\\sqrt{3}","c"],
            [constants,"\\frac{7\\pi}{3} in",undefined],
            [["15 cm²","15 cm³","21 cm²"],"15",undefined],
            [["15 cm²","15 cm³","21 cm²"],"15 cm³","b"],
            [["15 cm²","15.0 cm²","21 cm²"],"15",undefined],
        ]) assert.equal(await check(labels,ink),expected,ink+" "+labels.join(" | "));
        assert.equal(await check(["$\\sqrt{8}$","$2\\sqrt{2}$","$3$"],"2\\sqrt{2}"),undefined);
        assert.equal(await check(["$x=3$","$x=2$","$x=4$"],"2x=4"),"b");
        assert.equal(await check(["Positive","Negative","Neither"],"negative"),"b");
        assert.equal(await check(["$b$","$x$","$y$"],"b"),"a");
        assert.equal(await check(["$2x+2$","$2(x+1)$","$x+2$"],"2x+2"),undefined);
        assert.equal(await check(["$7\\big(2-9v^2\\big)$","$7\\Bigl(2+9v^2\\Bigr)$","$7v$"],"14-63v^2"),"a");
        assert.equal(await check(["$7\\bigv$","$v+1$","$v+2$"],"7v"),undefined);
        assert.equal(await matchPersonalChoice(field,{ink:["2x+6","2x+3"]},calculate,explicit),undefined);
    } finally {globalThis.fetch=oldFetch;}
});

test("symbolic roots and adjacent variable glyphs require component review",()=>{
    assert.equal(choiceNeedsComponentReview(["$3p+\\sqrt{p^3q}$","$3p+p^2$"]),true);
    assert.equal(choiceNeedsComponentReview(["$2ab$","$2a^2$"]),true);
    assert.equal(choiceNeedsComponentReview(["$7\\big(\\sqrt{2}-3v\\big)$","$7v$"]),false);
    assert.equal(choiceNeedsComponentReview(["$3x+2y$","$2x+3y$"]),false);
    assert.equal(choiceNeedsComponentReview(["$2\\sqrt{3}$","$3$","Positive","Negative"]),false);
    assert.equal(choiceNeedsComponentReview(["$12\\:\\textrm{cm}^2$","15 cm²","21 cm^2"]),false);
    assert.equal(choiceNeedsComponentReview(["$12\\:\\textrm{ft}^3$","15 ft³","21 ft^3"]),false);
    assert.equal(choiceNeedsComponentReview(["$\\frac{5\\pi}{3} ft$","$\\frac{7\\pi}{3} ft$","$\\sqrt{3} ft$"]),false);
});

test("short choice content matches shared function RHS and unique representative features",async()=>{
    const calculate=async (expression,decimalPlaces,cas)=>(await calculateSelectedFormula({expression,decimalPlaces,cas,exact:true})).text;
    const check=(optionLabels,ink)=>matchPersonalChoice({options:["a","b","c"],optionLabels},{ink:[ink]},calculate,()=>undefined);
    for(const [labels,ink,expected] of [
        [["$h(t)=2t+6$","$h(t)=2t+8$","$h(t)=3t+6$"],"2(t+3)","a"],
        [["$h(t)=2t+6$","$g(t)=2t+8$","$h(t)=3t+6$"],"2(t+3)",undefined],
        [["$h(t)=2t+6$","$h(t)=2(t+3)$","$h(t)=3t+6$"],"2(t+3)",undefined],
        [["$4x+6$","$4x+8$","$4x+10$"],"8","b"],
        [["$4x+6$","$5x+8$","$4x+10$"],"8",undefined],
        [["$4x+6$","$4x+4$","$4x+10$"],"4",undefined],
        [["$3x+2$","$5x+2$","$8x+2$"],"5","b"],
        [["$x^2+1$","$x^3+1$","$x^4+1$"],"3","b"],
        [["$p=q^{1/4}$","$p=q^{\\dfrac{3}{4}}$","$p=q^{5/7}$"],"\\frac{6}{8}","b"],
        [["$p=q^{1/4}$","$p=q^{3/4}$","$p=q^{5/7}$"],"q^(3/4)","b"],
        [["$p=q^{1/4}$","$p=q^{3/4}$","$p=q^{5/7}$"],"q^{(5/7)}","c"],
        [["$p=q^{1/4}$","$p=q^{3/4}$","$p=q^{5/7}$"],"(5/7)","c"],
        [["$p=q^{1/4}$","$p=q^{3/4}$","$p=q^{5/7}$"],"p=q^{0.75}","b"],
        [["$p=q^{1/4}$","$p=q^{3/4}$","$p=q^{5/7}$"],"3q/4",undefined],
        [["$p=q^{1/4}$","$p=q^{3/4}$","$p=q^{5/7}$"],"q^3/4",undefined],
        [["$p=q^{1/4}$","$p=q^{3/4}$","$p=q^{5/7}$"],"r^{3/4}",undefined],
        [["$p=q^{1/4}$","$p=q^{3/4}$","$p=q^{6/8}$"],"0.75",undefined],
        [["$p=q^{1/4}$","$p=r^{3/4}$","$p=q^{5/7}$"],"3/4",undefined],
        [["$p=q^{1/4}$","$r=q^{3/4}$","$p=q^{5/7}$"],"3/4",undefined],
        [["$(2,5)$","$(3,7)$","$(4,9)$"],"7","b"],
        [["$(2,5)$","$(3,7)$","$(7,9)$"],"7",undefined],
        [["positive correlation","negative correlation","zero correlation"],"negative","b"],
        [["positive correlation","not positive correlation","zero correlation"],"correlation",undefined],
        [["I and II only","II only","III only"],"III","c"],
        [["I and II only","II only","III only"],"I I I","c"],
        [["I and II only","II only","III only"],"I",undefined],
    ]) assert.equal(await check(labels,ink),expected,ink+" "+labels.join(" | "));
});

test("positional ticks require clear shapes and a unique statement set",()=>{
    const width=240,height=180;
    const layout={family:"roman",rows:[{id:1,x:35,y:25,width:135,height:22},{id:2,x:35,y:70,width:135,height:22},{id:3,x:35,y:115,width:135,height:22}]};
    const crop={left:0,top:0,width,height,scale:1};
    const canvas=()=>new Uint8ClampedArray(width*height*4).fill(255);
    function line(pixels,x1,y1,x2,y2){
        const steps=Math.max(Math.abs(x2-x1),Math.abs(y2-y1));
        for(let step=0;step<=steps;step++)for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){
            const x=Math.round(x1+(x2-x1)*step/steps)+dx,y=Math.round(y1+(y2-y1)*step/steps)+dy;
            const at=(y*width+x)*4;pixels[at+1]=pixels[at+2]=0;
        }
    }
    const tick=(pixels,x,y)=>{line(pixels,x,y+1,x+7,y+9);line(pixels,x+7,y+9,x+20,y-10);};
    let pixels=canvas();tick(pixels,15,35);tick(pixels,154,126);
    assert.deepEqual(markedStatements(pixels,width,height,crop,layout),{selected:[1,3]});
    const field={options:["a","b","c"],optionLabels:["I and II only","I and III only","III only"]};
    assert.equal(statementOption(field,layout,[1,3]),"b");
    assert.equal(statementOption({...field,optionLabels:["I and III only","I and III only","III only"]},layout,[1,3]),undefined);
    assert.equal(statementOption({...field,optionLabels:["I and II only","Unknown","III only"]},layout,[1,3]),undefined);
    pixels=canvas();tick(pixels,15,35);tick(pixels,15,56);
    assert.deepEqual(markedStatements(pixels,width,height,crop,layout),{ambiguous:true});
    pixels=canvas();tick(pixels,15,35);line(pixels,120,75,140,90);
    assert.deepEqual(markedStatements(pixels,width,height,crop,layout),{ambiguous:true});
    pixels=canvas();line(pixels,20,30,40,50);line(pixels,20,50,40,30);
    assert.deepEqual(markedStatements(pixels,width,height,crop,layout),{ambiguous:true});
});

test("choice ink review preserves isolated small marks without adding marks to continuous ink",()=>{
    const width=80,height=50,pixels=new Uint8ClampedArray(width*height*4).fill(255);
    function mark(x,y){const p=(y*width+x)*4;pixels[p+1]=0;pixels[p+2]=0;}
    for(let y=6;y<42;y++) for(let x=5;x<9;x++) mark(x,y);
    assert.equal(normalizeChoiceInk(pixels,width,height),undefined);
    for(let y=35;y<38;y++) for(let x=35;x<38;x++) mark(x,y);
    for(let y=6;y<42;y++) for(let x=62;x<66;x++) mark(x,y);
    const result=normalizeChoiceInk(pixels,width,height);
    assert.ok(result);
    assert.equal(result.width,width+24);
    const dot=((36+12)*result.width+36+12)*4;
    assert.equal(result.primary[dot],0);
    assert.equal(result.review[dot],0);
    const gap=((25+12)*result.width+23+12)*4;
    assert.equal(result.review[gap],255);
});

test("isolated formula review requires one connected glyph and two consistent transcriptions",async()=>{
    const width=80,height=70,pixels=new Uint8ClampedArray(width*height*4).fill(255);
    const mark=(x,y)=>{const at=(y*width+x)*4;pixels[at+1]=pixels[at+2]=0;};
    for(let y=10;y<55;y++) for(let x=20;x<25;x++) mark(x,y);
    for(let y=10;y<14;y++) for(let x=10;x<25;x++) mark(x,y);
    assert.deepEqual(singleInkBounds(pixels,width,height),{left:10,top:10,width:15,height:45});
    for(let y=10;y<55;y++) mark(52,y);
    assert.equal(singleInkBounds(pixels,width,height),undefined);
    assert.equal(singleInkBounds(new Uint8ClampedArray(pixels.length).fill(255),width,height),undefined);
    const results=[{latex:"6",formulas:["6"],sourceFormulas:["6"]},{latex:"6",formulas:["6"],sourceFormulas:["6"]}];
    let count=0;
    assert.equal(await confirmIsolatedGlyph(["primary","review"],async()=>results[count++]),results[0]);
    for(const alternate of [undefined,{latex:"8",formulas:["8"]},{latex:"6\n8",formulas:["6","8"]},
        {latex:"6",formulas:["6"],sourceFormulas:["3+3"]},{latex:"8",formulas:["8"],sourceFormulas:["6"]}]) {
        count=0;
        assert.equal(await confirmIsolatedGlyph(["primary","review"],async()=>count++===0?results[0]:alternate),undefined);
    }
    assert.equal(await confirmIsolatedGlyph(undefined,async()=>{throw Error("No model call expected");}),undefined);
});
