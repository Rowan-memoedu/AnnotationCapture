import {selectWebAnswerFields,positionedWebAnswerField,formatWebAnswers,calculateWebAnswers,resolveCaptureResultAnswers} from "../main/webAnswerFormats";
import {calculateWhiteboardResult} from "../main/whiteboardCalculator";
import {mathAcademyRecognitionParts} from "../main/mathAcademy";
import {rpc} from "./editor";

import {asPng} from "./area";
export {asPng,chooseArea,cropImage} from "./area";
export async function calculate(expression,decimalPlaces,cas=true) {
    const result=await calculateWhiteboardResult(expression,cas,decimalPlaces,true);
    return result.text;
}
export async function readInk({page,image,mode,action,target,preferences}) {
    const fill=action==="fill" || action==="computeFill";
    const begin=await rpc("begin",{page,fill,offerFill:!fill});
    const {ticket,context,fieldBoxes}=begin;
    const png=await asPng(image.png);
    if (!fill) {
        const calc=action==="calculate";
        if (calc && image.expression) return {text:image.expression};
        const format=calc?"calculator":action==="readText"?"auto":action==="preferred"?preferences.outputFormat || "latex":
            action==="academy"?"mathAcademy":"latex";
        const outputFormat=format.startsWith("calculator")?"calculator":format==="mathAcademy"?"latex":format;
        const value=await rpc("read",{ticket,png,options:{outputFormat,formulaMode:"shared",provider:preferences.ocrProvider}});
        if(!value.latex) throw Error("未识别到可用的公式");
        const link=context?.fields.length && context.fields.every(f=>["latex","text"].includes(f.format)) ?
            {identity:begin.identity} : {};
        if(format==="mathAcademy") {
            try {return {...link,...mathAcademyRecognitionParts(value.latex)};}
            catch {return {text:value.latex,warning:"MA 格式不兼容，已保留原始 LaTeX"};}
        }
        if(format==="calculatorCas" || format==="calculatorDecimal")
            return {...link,text:await calculate(value.latex,format==="calculatorDecimal"?preferences.calculatorDecimalPlaces??6:undefined)};
        return {...link,text:value.latex};
    }
    const spec={context,fieldBoxes,siteId:"math-academy",partial:true};
    let preferred=target;
    const guides=[];
    const crop=image.crop;
    if (mode==="page" && crop && fieldBoxes) {
        const {left,top,width,height,scale}=crop;
        preferred ||= positionedWebAnswerField(spec,{bounds:{x:0,y:0},scaleFactor:scale},
            {x:left,y:top,width,height});
        const clamp=x=>Math.min(1000,Math.max(0,Math.round(1000*x)));
        for (const box of fieldBoxes) {
            const x=box.x*scale-left, y=box.y*scale-top;
            const l=clamp(x/width), t=clamp(y/height);
            const r=clamp((x+box.width*scale)/width), b=clamp((y+box.height*scale)/height);
            if(l<r && t<b) guides.push([box.id,l,t,r,b]);
        }
    }
    if(preferred && !context.fields.some(f=>f.id===preferred)) throw Error("请重新选择答题框");
    const selection=selectWebAnswerFields(spec,guides,preferred);
    const includeCalculation=action==="computeFill";
    const options={targetIds:selection.context.targetIds,fieldBoxes:selection.guides,includeCalculation,
        layout:selection.context.question.slice(context.question.length)};
    if(includeCalculation && preferences.decimal) options.decimalPlaces=preferences.calculatorDecimalPlaces;
    const data=await rpc("read",{ticket,png,options});
    if(data.status!=="ready" || !data.answers?.length) throw Error(data.message || "请选中独立答案或指定答题框");
    const fields=new Map(context.fields.map(field=>[field.id,field]));
    for(const {id,value} of data.answers) {
        const field=fields.get(id);
        if(!field || !value?.trim() || (options.targetIds && !options.targetIds.includes(id)) ||
           (field.options && !field.options.includes(value))) throw Error("识别结果与原题控件不一致");
        fields.delete(id);
    }
    const answers=includeCalculation ? await calculateWebAnswers(spec,data.answers,options.decimalPlaces) :
        formatWebAnswers(spec,data.answers);
    return {ticket,answers,identity:begin.identity,text:answers.map(a=>a.value).join("\n")};
}
export async function pinnedAnswers(page,card,preferredId) {
    const {ticket,identity,context}=await rpc("begin",{page,fill:true});
    if(!card.identity || identity!==card.identity) throw Error("题目或原有答案已更改，请重新识别");
    const answers=card.answers || await resolveCaptureResultAnswers({siteId:"math-academy",context,partial:true},
        {latex:card.text,displayParts:card.parts?.map(text=>({text}))},{preferredId:preferredId||undefined});
    return {ticket,answers,text:answers.map(a=>a.value).join("\n")};
}
export async function writeAnswers({ticket,answers},text,overwrite,english=false) {
    const values=text.trim().split(/\r?\n/);
    if(values.length!==answers.length || values.some(v=>!v.trim())) throw Error("请按原顺序每空填写一行");
    const message={ticket,answers:answers.map(({id},i)=>({id,value:values[i].trim()}))};
    try {
        let result=await rpc("write",{...message,overwriteIds:overwrite?answers.map(a=>a.id):[]});
        if(result.conflicts?.length) {
            if(!confirm(english?"Replace existing answers in "+result.conflicts.join(", ")+"?":
                "将替换已有答案 "+result.conflicts.join("、")+"。继续填写？")) throw Error("已取消覆盖，原答案未改动");
            result=await rpc("write",{...message,overwriteIds:result.conflicts});
        }
        if(!result.filled) throw Error("请检查原题答案");
        return result.filled;
    } catch(error) {
        const receipt=await rpc("receipt",{ticket}).catch(()=>null);
        if(receipt?.filled) return receipt.filled;
        throw error;
    }
}
