import {selectWebAnswerFields,positionedWebAnswerField,formatWebAnswers,calculateWebAnswers,resolveCaptureResultAnswers} from "../main/webAnswerFormats";
import {calculateWhiteboardResult} from "../main/whiteboardCalculator";
import {recognitionCard, recognitionRequest} from "./result-card";
import {decimalPlaces} from "./tool-strip";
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
        const format=action==="calculate"?(preferences.cas===false?"calculator":"calculatorCas"):
            preferences.outputFormat || "latex";
        const options={...recognitionRequest(format),formulaMode:"shared",provider:preferences.ocrProvider};
        const value=action==="calculate" && image.expression ? {latex:image.expression} :
            await rpc("read",{ticket,png,options});
        if(!value.latex) throw Error("未识别到可用的公式");
        const card=await recognitionCard(value,format,calculateWhiteboardResult,
            decimalPlaces(preferences),preferences.academyStudy===true);
        if(!card.review && context?.fields.length && context.fields.every(f=>["latex","text"].includes(f.format)))
            card.identity=begin.identity;
        if(!card.review && context?.fields.length===1 && context.fields[0].format==="choice" && card.displayParts.length===1) {
            const field=context.fields[0];
            const value=choiceAnswer(field,card.displayParts[0].text);
            if(value) {
                card.identity=begin.identity;
                card.choice=field;
                card.answers=[{id:field.id,value}];
            }
        }
        return card;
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
    if(includeCalculation && preferences.decimal) options.decimalPlaces=decimalPlaces(preferences);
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
    const displayParts=answers.map(({id,value:text})=>context.fields.find(field=>field.id===id)?.format==="latex"?{text,latex:text}:{text});
    return {ticket,answers,identity:begin.identity,displayParts,text:answers.map(a=>a.value).join("\n")};
}
export function choiceAnswer(field,text) {
    const value=text.trim();
    if(!/^[a-z]$/i.test(value)) return;
    const matches=field.options?.filter(option=>option.toLowerCase()===value.toLowerCase()) || [];
    if(matches.length===1) return matches[0];
}
export async function pinnedAnswers(page,card,preferredId,index) {
    const {ticket,identity,context}=await rpc("begin",{page,fill:true});
    if(!card.identity || identity!==card.identity) throw Error("题目或原有答案已更改，请重新识别");
    const single=index!==undefined;
    const entries=card.displayParts || [{text:card.text}];
    if(single) {
        const id=card.answers?.[index]?.id || preferredId ||
            (entries.length===context.fields.length?context.fields[index]?.id:undefined);
        if(id && context.fields.some(f=>f.id===id)) context.targetIds=[id];
    }
    const answers=card.answers?(single?[card.answers[index]]:card.answers):
        await resolveCaptureResultAnswers({siteId:"math-academy",context,partial:true},
            {latex:card.text,displayParts:single?[entries[index]]:entries},{preferredId:preferredId||undefined});
    return {ticket,answers,card,text:answers.map(a=>a.value).join("\n")};
}
export async function writeAnswers({ticket,answers,card},text,overwrite,english=false) {
    const accept=receipt=>{
        if(card && receipt.nextIdentity) card.identity=receipt.nextIdentity;
        return receipt.filled;
    };
    const values=text===answers.map(a=>a.value).join("\n") ? answers.map(a=>a.value) : text.trim().split(/\r?\n/);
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
        return accept(result);
    } catch(error) {
        const receipt=await rpc("receipt",{ticket}).catch(()=>null);
        if(receipt?.filled) return accept(receipt);
        throw error;
    }
}
