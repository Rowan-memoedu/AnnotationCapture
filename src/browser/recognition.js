import {selectWebAnswerFields,positionedWebAnswerField,formatWebAnswers,calculateWebAnswers} from "../main/webAnswerFormats";
import {calculateWhiteboardResult} from "../main/whiteboardCalculator";
import {mathAcademyRecognition} from "../main/mathAcademy";
import {rpc} from "./editor";

export async function asPng(blob) {
    if(typeof blob==="string") return blob;
    return new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=()=>reject(reader.error);
        reader.readAsDataURL(blob);
    });
}
export async function calculate(expression,decimalPlaces,cas=true) {
    const result=await calculateWhiteboardResult(expression,cas,decimalPlaces,true);
    return result.text;
}
export async function readInk({page,image,mode,action,target,preferences}) {
    const fill=action==="fill" || action==="computeFill";
    const begin=await rpc("begin",{page,fill});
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
        if(format==="mathAcademy") {
            try {return {text:mathAcademyRecognition(value.latex)};}
            catch {return {text:value.latex,warning:"MA 格式不兼容，已保留原始 LaTeX"};}
        }
        if(format==="calculatorCas" || format==="calculatorDecimal")
            return {text:await calculate(value.latex,format==="calculatorDecimal"?preferences.calculatorDecimalPlaces??6:undefined)};
        return {text:value.latex};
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
    return {ticket,answers,text:answers.map(a=>a.value).join("\n")};
}
export async function writeAnswers({ticket,answers},text,overwrite) {
    const values=text.trim().split(/\r?\n/);
    if(values.length!==answers.length || values.some(v=>!v.trim())) throw Error("请按原顺序每空填写一行");
    const message={ticket,answers:answers.map(({id},i)=>({id,value:values[i].trim()}))};
    try {
        let result=await rpc("write",{...message,overwriteIds:overwrite?answers.map(a=>a.id):[]});
        if(result.conflicts?.length) {
            if(!confirm("将替换已有答案 "+result.conflicts.join("、")+"。继续填写？")) throw Error("已取消覆盖，原答案未改动");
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
export async function chooseArea(container,signal) {
    const box=document.createElement("div"),rect=document.createElement("i");
    box.className="crop";
    box.tabIndex=0;
    box.append(rect);
    container.append(box);
    box.focus();
    try {
        return await new Promise((resolve,reject)=>{
            const cancel=()=>reject(Error("已取消框选"));
            signal.addEventListener("abort",cancel,{once:true});
            box.onkeydown=e=>{if(e.key==="Escape") cancel();};
            let x,y;
            box.onpointerdown=e=>{
                x=e.clientX;y=e.clientY;
                box.setPointerCapture(e.pointerId);
            };
            box.onpointermove=e=>{
                if(x===undefined) return;
                Object.assign(rect.style,{left:Math.min(x,e.clientX)+"px",top:Math.min(y,e.clientY)+"px",
                    width:Math.abs(e.clientX-x)+"px",height:Math.abs(e.clientY-y)+"px"});
            };
            box.onpointerup=e=>{
                box.onpointermove(e);
                const area=rect.getBoundingClientRect();
                if(area.width<5 || area.height<5) cancel();
                else resolve(area);
            };
            box.onpointercancel=cancel;
        });
    } finally {box.remove();}
}
export async function cropImage(source,area,bounds) {
    const image=new Image();
    image.src=await asPng(source);
    await image.decode();
    const sx=image.width/bounds.width,sy=image.height/bounds.height;
    const canvas=document.createElement("canvas");
    canvas.width=Math.round(area.width*sx);canvas.height=Math.round(area.height*sy);
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="white";
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,(bounds.left-area.left)*sx,(bounds.top-area.top)*sy);
    return {png:canvas.toDataURL(),crop:{left:area.left*sx,top:area.top*sy,width:canvas.width,height:canvas.height,scale:sx}};
}
