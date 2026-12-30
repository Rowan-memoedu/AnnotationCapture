import {selectWebAnswerFields,positionedWebAnswerField,formatWebAnswers,calculateWebAnswers,resolveCaptureResultAnswers} from "../main/webAnswerFormats";
import {calculateWhiteboardResult,warmWhiteboardCalculator} from "../main/whiteboardCalculator";
import {recognitionCard, recognitionRequest} from "./result-card";
import {rpc} from "./editor";

import {asPng,prepareCalculationInk} from "./area";
import {matchPersonalChoice,choiceHasUnits,caseOnlyChoiceAlternative} from "./choice-content";
import {prepareChoiceInk,choiceNeedsComponentReview,prepareComponentReview} from "./choice-ink";
import {prepareIsolatedInk,confirmIsolatedGlyph} from "./isolated-ink-review";
import {readStatementMarks,statementOption} from "./statement-choice";
const unreadable="无法辨认，请缩小选区或调整原稿";
export async function calculate(expression,decimalPlaces,cas=true) {
    const result=await calculateWhiteboardResult(expression,cas,decimalPlaces,true);
    return result.text;
}
export async function readInk({page,image,mode,target,preferences,signal,valid,trace,intent}) {
    const {format,decimalPlaces}=image;
    const read=message=>trace?trace.read(message.png,()=>rpc("read",message),message.options?.reviewPng):rpc("read",message);
    // Only submission needs a question-aware mapping. Ordinary recognition
    // transcribes the selected ink without requiring a matching field.
    const submitting=intent==="submit";
    const mapFields=submitting && ["latex","calculatorCas","calculatorDecimal"].includes(format);
    const [begin,png]=await Promise.all([rpc("begin",{page,offerFill:true,mapFields,mapChoice:submitting&&!image.screen}),asPng(image.png)]);
    let {ticket,context,fieldBoxes,mapped}=begin;
    const retryRead=async()=>{
        signal?.throwIfAborted();
        if(valid && !await valid()) throw Error("笔迹或页面已变化，请重新识别");
        signal?.throwIfAborted();
        const next=await rpc("begin",{page,offerFill:true,previousTicket:ticket});
        signal?.throwIfAborted();
        if(next.identity!==begin.identity) throw Error("题目或原有答案已更改，请重新识别");
        ticket=next.ticket;
        return next;
    };
    let choiceClarify;
    if(begin.choiceMapped) {
        if(image.statementAttempt && (begin.statementLayout || image.statementLayout?.layout)) {
            const layout=begin.statementLayout || image.statementLayout.layout;
            const marks=await readStatementMarks(png,image.crop,layout);
            if(marks) {
                if(!image.statementLayout || image.statementLayout.identity!==begin.identity ||
                   JSON.stringify(image.statementLayout.layout)!==JSON.stringify(begin.statementLayout) || layout.complete===false || marks.ambiguous)
                    throw Error("题面勾选位置或笔迹不明确，请只圈选当前题目对应的勾");
                const field=begin.context.fields[0];
                const value=statementOption(field,layout,marks.selected);
                if(!value) throw Error("勾选的陈述无法唯一对应原题选项，请检查后重新圈选");
                return choiceCard(begin,field,{id:field.id,value});
            }
        }
        const choice=await readChoice(begin,png,format,decimalPlaces,read);
        if(choice.identity || choice.review) return choice;
        choiceClarify=choice.warning;
        // An ambiguous choice can still be copied as ordinary transcription.
        // Never enable filling from a general OCR result after that decision.
        const retry=await retryRead();
        ({ticket,context,fieldBoxes,mapped}=retry);
    }
    async function readUnmapped() {
        const options={...recognitionRequest(format),formulaMode:"shared",provider:preferences.ocrProvider,includeReadings:true};
        let value;
        try {
            const calculationPng=await asPng(await prepareCalculationInk(png,format,image.screen));
            signal?.throwIfAborted();
            if(valid && !await valid()) throw Error("笔迹或页面已变化，请重新识别");
            signal?.throwIfAborted();
            const reading=read({ticket,png:calculationPng,options});
            // A cold symbolic module can take time to parse on the page's
            // main thread. Dispatch the vision request before starting it.
            if(format?.startsWith("calculator")) void warmWhiteboardCalculator().catch(()=>{});
            value=await reading;
        }
        catch(error) {
            if(choiceClarify || image.screen || !options.multipleFormulas || error.message!==unreadable)
                throw Error(choiceClarify || error.message);
            const views=await prepareIsolatedInk(png);
            value=await confirmIsolatedGlyph(views,async view=>{
                await retryRead();
                try {return await read({ticket,png:view,options});}
                catch(reviewError) {if(reviewError.message!==unreadable) throw reviewError;}
            });
            if(!value) throw error;
        }
        if(!value.latex) throw Error("未识别到可用的公式");
        const card=await recognitionCard(value,format,calculateWhiteboardResult,
            decimalPlaces,preferences.academyStudy===true);
        if(choiceClarify) return {...card,review:true,warning:choiceClarify};
        if(!card.review && context?.fields.length && context.fields.every(f=>["latex","text"].includes(f.format)))
            card.identity=begin.identity;
        if(!card.review && context?.fields.length===1 && context.fields[0].format==="choice" && card.displayParts.length===1) {
            const field=context.fields[0];
            // A recognition-only result can be filled manually later. Resolve
            // the option at that time, with the current question binding.
            card.identity=begin.identity;
            card.choice=field;
        }
        return card;
    }
    if(!mapped) return readUnmapped();
    const spec={context,fieldBoxes,siteId:"math-academy",partial:true};
    let preferred=target;
    const guides=[];
    const crop=image.crop;
    if (mode==="page" && crop && fieldBoxes) {
        const {left,top,width,height,scale}=crop;
        // Use the user's original selection to choose the field. Guide coordinates
        // must instead be relative to the actual pixels sent to the provider.
        const area=image.selection||crop;
        preferred ||= positionedWebAnswerField(spec,{bounds:{x:0,y:0},scaleFactor:scale},
            {x:area.left,y:area.top,width:area.width,height:area.height});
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
    const includeCalculation=format!=="latex";
    const options={targetIds:selection.context.targetIds,fieldBoxes:selection.guides,includeCalculation,includeReadings:true,
        layout:selection.context.question.slice(context.question.length)};
    if(format==="calculatorDecimal") options.decimalPlaces=decimalPlaces;
    const reading=read({ticket,png,options});
    if(includeCalculation) void warmWhiteboardCalculator().catch(()=>{});
    const data=await reading;
    const reviewMapping=async warning=>{
        const card=choiceReviewCard(data.readings,warning);
        if(card.review) return card;
        choiceClarify=warning;
        await retryRead();
        return readUnmapped();
    };
    if(data.status!=="ready" || !data.answers?.length)
        return reviewMapping(data.message || "请选中独立答案或指定答题框");
    const fields=new Map(context.fields.map(field=>[field.id,field]));
    for(const {id,value} of data.answers) {
        const field=fields.get(id);
        if(!field || !value?.trim() || (options.targetIds && !options.targetIds.includes(id)) ||
           (field.options && !field.options.includes(value))) return reviewMapping("识别结果与原题控件不一致");
        fields.delete(id);
    }
    let answers;
    try {
        answers=includeCalculation ? await calculateWebAnswers(spec,data.answers,options.decimalPlaces) :
            formatWebAnswers(spec,data.answers);
    } catch(error) {return reviewMapping(error.message);}
    const displayParts=answers.map(({id,value:text})=>context.fields.find(field=>field.id===id)?.format==="latex"?{text,latex:text}:{text});
    const calculationSource=includeCalculation && answers.length===1?data.answers[0].calculation:undefined;
    return {ticket,answers,identity:begin.identity,displayParts,calculationSource,outputFormat:format,text:answers.map(a=>a.value).join("\n")};
}
async function readChoice(begin,png,format,decimalPlaces,read) {
    const field=begin.context.fields[0];
    const options={targetIds:[field.id],includeReadings:true,includeCalculation:format==="calculatorCas" || format==="calculatorDecimal"};
    if(format==="calculatorDecimal") options.decimalPlaces=decimalPlaces;
    const prepared=await prepareChoiceInk(png);
    if(prepared.reviewPng) options.reviewPng=prepared.reviewPng;
    const componentReview=choiceNeedsComponentReview(field.optionLabels);
    if(componentReview) {
        const view=await prepareComponentReview(png);
        if(view) {options.reviewPng=view;options.choiceReviewLayout="components";}
    }
    const data=await read({ticket:begin.ticket,png:prepared.png,options});
    if(data.status==="transcribed") {
        data.readings=[...(data.ink||[]),...(data.review?.ink||[])];
        const declared=[...begin.context.question.matchAll(/\bto\s+\$?(\d+)\$?\s+decimal places?\b/gi)].map(match=>Number(match[1]));
        const precision=new Set(declared);
        const digits=precision.size===1 && declared[0]<=14?declared[0]:options.decimalPlaces;
        let value=await matchPersonalChoice(field,data,calculate,choiceAnswer,digits);
        const alternate=data.review?await matchPersonalChoice(field,data.review,calculate,choiceAnswer,digits):undefined;
        const explicit=data.ink?.length===1 && value && choiceAnswer(field,data.ink[0])===value &&
            !field.optionLabels?.some(label=>/^\$?[A-Za-z]\$?$/.test(label.trim()));
        if(componentReview && !explicit && (!options.choiceReviewLayout || !value || alternate!==value))
            return choiceReviewCard(data.readings,"两次笔迹识别不一致或缺少独立字形确认，请核对变量、根号和指数后重新圈选。");
        if(data.review) {
            if(choiceHasUnits(field.optionLabels) && alternate!==value || value && data.review.ink?.length && value!==alternate)
                return choiceReviewCard(data.readings,"两次笔迹识别匹配到不同选项，请核对后重新圈选");
            // A context-aware second read cannot invent a value absent from the ink.
            const key=text=>text.replace(/\s|\$|[{}]/g,"").toLowerCase();
            if(!value && alternate && data.ink?.length===1 && data.review.ink?.length===1 &&
                key(data.ink[0])===key(data.review.ink[0])) value=alternate;
        }
        if(!value) return choiceReviewCard(data.readings,"请圈选与一个选项等价的最终答案");
        if(!explicit && caseOnlyChoiceAlternative(field,value))
            return choiceReviewCard(data.readings,"选项仅在变量大小写上有差异，请确认后填写。");
        data.status="ready";
        data.answers=[{id:field.id,value}];
    }
    if(data.status==="clarify") return choiceReviewCard(data.readings,data.message || "请圈选与一个选项等价的最终答案");
    if(data.status!=="ready" || data.answers?.length!==1)
        return choiceReviewCard(data.readings,"识别结果与原题控件不一致");
    const answer=data.answers[0];
    if(answer.id!==field.id || !field.options.includes(answer.value))
        return choiceReviewCard(data.readings,"识别结果与原题控件不一致");
    return choiceCard(begin,field,answer,data.readings);
}
function choiceCard(begin,field,answer,readings) {
    const label=field.optionLabels?.[field.options.indexOf(answer.value)] || answer.value;
    const formula=label.startsWith("$") && label.endsWith("$");
    const text=formula?label.slice(1,-1):label;
    const raw=choiceReviewCard(readings);
    return {identity:begin.identity,choice:field,answers:[answer],text:raw.text||text,
        displayParts:raw.displayParts||[formula?{text,latex:text}:{text}],matchedLabel:/^[a-z]$/i.test(answer.value)?`${answer.value.toUpperCase()} · ${label}`:label};
}
function choiceReviewCard(readings,warning) {
    if(!Array.isArray(readings)) return {warning};
    const values=[...new Set(readings.filter(value=>typeof value==="string" && value.trim() && value.length<=8192))].slice(0,12);
    return values.length?{review:true,warning,text:values.join("\n"),parts:values,
        displayParts:values.map(text=>({text,latex:text}))}:{warning};
}
export function choiceAnswer(field,text) {
    let value=text.trim();
    for(const [left,right] of [["$","$"],["\\(","\\)"],["\\[","\\]"],["(",")"],["[","]"],["<",">"],
        ["⟨","⟩"],["\\boxed{","}"],["\\text{","}"],["\\mathrm{","}"]]) {
        if(value.startsWith(left) && value.endsWith(right) && value.length>left.length+right.length) value=value.slice(left.length,-right.length).trim();
    }
    const label=/^([a-z])\s*[).]?$/i.exec(value);
    if(!label) return;
    value=label[1];
    const matches=field.options?.filter(option=>option.toLowerCase()===value.toLowerCase()) || [];
    if(matches.length===1) return matches[0];
}
export async function pinnedAnswers(page,card,preferredId,index,editedChoice) {
    if(card.review) throw Error("请核对识别结果后重新提交");
    const {ticket,identity,context}=await rpc("begin",{page,fill:true});
    if(!card.identity || identity!==card.identity) throw Error("题目或原有答案已更改，请重新识别");
    const single=index!==undefined;
    const entries=card.displayParts || [{text:card.text}];
    if(card.choice && (!card.answers || editedChoice!==undefined)) {
        const field=context.fields.find(field=>field.id===card.choice.id);
        if(!field || field.format!=="choice" || entries.length!==1 && editedChoice===undefined)
            throw Error("请填写与唯一选项对应的答案");
        const ink=editedChoice===undefined?entries[0].text:editedChoice;
        const value=await matchPersonalChoice(field,{ink:[ink]},calculate,choiceAnswer);
        const explicit=choiceAnswer(field,ink)===value &&
            !field.optionLabels?.some(label=>/^\$?[A-Za-z]\$?$/.test(label.trim()));
        if(!value || !explicit && caseOnlyChoiceAlternative(field,value))
            throw Error("请填写与唯一选项等价的答案，或填写单个有效选项编号");
        return {ticket,answers:[{id:field.id,value}],card,text:value};
    }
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
