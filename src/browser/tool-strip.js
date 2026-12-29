export {toolStrip} from "../renderer/annotation/toolStrip";
import {bindDefaultFormat,formatLabel} from "../renderer/annotation/recognitionControls";
import {outputFormats,submitTools,webAnswerModes} from "../../lib/annotation";
import {toolIcon} from "../renderer/annotation/toolIcons";
import {resultPreview} from "./result-card";
export {toolIcon};
export {recognitionCard, recognitionRequest, resultPreview} from "./result-card";
export {submitTools};
import {captureResultSlot} from "../renderer/annotation/captureResult";

// The same local capture icons and commands serve both browser hosts.
// Keep the popover inside the tray for focus, Escape and pointer ownership,
// but out of layout so a hover cannot move the primary click target.
function actionFlyout(strip, trigger, {local, preferences, save, report, region, decimal}) {
    const root=trigger.closest(".inkEdgeTray");
    const pane=document.createElement("div");
    pane.className="inkFlyout";
    root.append(pane);
    const position=()=>{
        const bar=root.getBoundingClientRect(), box=trigger.getBoundingClientRect();
        const bounds=root.parentElement.getBoundingClientRect();
        const center=box.left+box.width/2;
        pane.style.setProperty("--ink-limit",Math.max(0,bounds.width-16)+"px");
        const width=pane.offsetWidth;
        const left=Math.max(bounds.left+8,Math.min(center-width/2,bounds.right-width-8));
        pane.style.left=left-bar.left-root.clientLeft+"px";
        pane.style.top=trigger.parentElement.getBoundingClientRect().bottom-bar.top+13+"px";
        pane.style.setProperty("--ink-tip",center-left-pane.clientLeft+"px");
    };
    strip.extend(trigger,pane,false,()=>{
        position();
        const observer=new ResizeObserver(position);
        for(const item of [pane,root,root.parentElement]) observer.observe(item);
        return ()=>{
            observer.disconnect();
            for(const row of pane.querySelectorAll(".inkOption")) row.hidden=true;
            for(const button of pane.querySelectorAll("[aria-expanded]")) button.setAttribute("aria-expanded","false");
        };
    });
    const add=([icon,zh],en,run)=>{
        const button=document.createElement("button");
        button.type="button";
        button.textContent=local(zh,en);
        toolIcon(button,icon);
        pane.append(button);
        button.addEventListener("click",async event=>{
            if(!event.isTrusted || trigger.disabled || trigger.hidden) return;
            try {await run();}
            catch(error) {report(error.message);}
        });
        return button;
    };
    function option(item,en,label,control,init) {
        const row=document.createElement("label");
        row.className="inkOption";
        row.hidden=true;
        row.append(label,control);
        const button=add(item,en,()=>{
            const open=row.hidden;
            for(const other of pane.querySelectorAll(".inkOption")) other.hidden=true;
            for(const b of pane.querySelectorAll("[aria-expanded]")) b.setAttribute("aria-expanded","false");
            if(!open) return;
            init?.();
            row.hidden=false;
            button.setAttribute("aria-expanded","true");
            control.focus({preventScroll:true});
            if(control.type==="number") control.select();
        });
        button.setAttribute("aria-expanded","false");
        pane.append(row);
        return button;
    }
    const area=add(submitTools.region,"Select region",region);
    const round=add(submitTools.decimal,"Keep decimals",decimal);
    const input=document.createElement("input");
    input.type="number";
    input.min="0";
    input.max="14";
    input.required=true;
    const reset=()=>{input.value=String(decimalPlaces(preferences()));};
    const settings=option(submitTools.settings,"Settings",local("小数位数","Decimal places"),input,reset);
    input.addEventListener("change",async()=>{
        if(!input.validity.valid) {
            reset();
            report(local("小数位数应在 0–14 之间","Choose 0–14 decimal places"));
            return;
        }
        try {await save({calculatorDecimalPlaces:input.valueAsNumber});}
        catch(error) {reset();report(error.message);}
    });
    input.addEventListener("keydown",e=>{
        if(e.isComposing) return;
        if(e.key==="Escape") reset();
        if(e.key==="Enter") {
            e.preventDefault();
            settings.focus({preventScroll:true});
        }
    });
    area.dataset.inkAction="region";
    round.dataset.inkAction="decimal";
    settings.dataset.inkAction="precision";
    return {pane,area,round,settings,add,option};
}

// Both hosts supply effects, never a list of buttons. The same conditions
// drive the rendered surface and the cross-host acceptance matrix.
export const boardActions = Object.freeze({
    submit:["region","decimal","precision","field","review","computeFill","selection"],
    recognize:["region","decimal","precision","screen","calculate","preferred"],
    more:["expression","language","settings","export"],
    result:["fill","copy","pin","insert","exact","decimal","back"],
});

function requireEffects(effects,keys) {
    for(const key of keys) if(typeof effects[key]!=="function") throw Error("Missing board action: "+key);
}

function assertGroup(name,pane) {
    const actual=[...pane.querySelectorAll("[data-ink-action]")].map(b=>b.dataset.inkAction);
    if(actual.join()!==boardActions[name].join()) throw Error("Invalid board actions: "+name);
}

function visible(element,value) {
    if(element.hidden===!!value) element.hidden=!value;
}

function command(parent,name,icon,label,run,report) {
    requireEffects({[name]:run},[name]);
    const button=document.createElement("button");
    button.type="button";
    button.textContent=label;
    button.addEventListener("click",async e=>{
        if(!e.isTrusted || button.disabled || button.hidden) return;
        try {await run();}
        catch(error) {report(error.message);}
    });
    toolIcon(button,icon);
    button.dataset.inkAction=name;
    parent.append(button);
    return button;
}

export function boardCommands(strip,{submit,recognize,more,local,preferences,save,report,run}) {
    requireEffects(run,["submitRegion","submitDecimal","region","decimal","review","computeFill",
        "selection","screen","calculate","preferred","expression","language","settings","export"]);
    const common={local,preferences,save,report};
    const sending=actionFlyout(strip,submit,{...common,region:run.submitRegion,decimal:run.submitDecimal});
    const reading=actionFlyout(strip,recognize,{...common,region:run.region,decimal:run.decimal});
    const target=document.createElement("select");
    const label=local("答题框","Answer field");
    target.setAttribute("aria-label",label);
    const field=sending.option(["position","答题框"],"Answer field",label,target);
    target.onchange=()=>field.setAttribute("aria-pressed",String(!!target.value));
    const review=sending.add(["scan","识别填答"],"Review answers",run.review);
    const computeFill=sending.add(["formula","计算填答"],"Calculate and fill",run.computeFill);
    const selection=sending.add(["free_select","提交选区"],"Submit selection",run.selection);
    const screen=reading.add(["screen","框选网页识别"],"Read screen region",run.screen);
    const calculate=reading.add(["formula","计算"],"Calculate",run.calculate);
    const preferred=reading.add(["ocr","按偏好识别"],"Use default format",run.preferred);
    for(const [name,b] of Object.entries({field,review,computeFill,selection,screen,calculate,preferred}))
        b.dataset.inkAction=name;
    sending.pane.dataset.inkGroup="submit";
    reading.pane.dataset.inkGroup="recognize";
    const add=(name,icon,zh,en)=>command(more,name,icon,local(zh,en),run[name],report);
    add("expression","text","输入原式","Enter expression");
    add("language","translate","白板语言","Whiteboard language");
    add("settings","setting","设置","Settings");
    add("export","save","导出原稿","Export ink");

    assertGroup("submit",sending.pane);
    assertGroup("recognize",reading.pane);
    assertGroup("more",more);
    function fields(count,reset=false) {
        if(!reset && target.length===count+1) return;
        target.replaceChildren(new Option(local("自动定位","Automatic"),""));
        for(let i=1;i<=count;i++) target.add(new Option(local("第 "+i+" 空","Field "+i),"s"+i));
        target.onchange();
    }
    function update({canSubmit,canCalculate,canSubmitCalculation,canFill,hasSelection}) {
        visible(sending.area,canSubmit);
        for(const b of [sending.round,sending.settings]) visible(b,canSubmit && canCalculate && canSubmitCalculation);
        visible(selection,canSubmit && hasSelection);
        visible(field,canFill && target.length>1);
        visible(review,canFill);
        visible(computeFill,canFill && canCalculate);
        for(const b of [reading.round,reading.settings,calculate]) visible(b,canCalculate);
        if((!sending.pane.hidden && !canSubmit) || [sending,reading].some(group=>
            group.pane.querySelector('button[hidden][aria-expanded="true"]'))) strip.hide();
    }
    return {target,fields,update,screen,sending,reading};
}

export function resultEditor(parent,{local,report,preferences,save,typeset,calculate,fill,pin,insert,back}) {
    requireEffects({typeset,calculate,fill,pin,insert,back},["typeset","calculate","fill","pin","insert","back"]);
    const panel=document.createElement("div");
    panel.className="inkEditor";
    panel.hidden=true;
    parent.append(panel);
    const preview=document.createElement("div");
    preview.className="inkResultPreview";
    const editor=document.createElement("textarea");
    editor.rows=2;
    editor.maxLength=8192;
    editor.setAttribute("aria-label",local("识别结果与原式","Recognition result and expression"));
    panel.append(preview,editor);
    let binding,timer,epoch=0;
    const add=(name,icon,zh,en,run)=>command(panel,name,icon,local(zh,en),run,report);
    const write=add("fill","paste","填入","Fill",async()=>{
        if(!binding) return;
        const op=binding;
        write.disabled=true;
        try {
            if(await fill(op,editor.value) && op===binding) write.hidden=true;
        } finally {write.disabled=false;}
    });
    write.classList.add("primary");
    add("copy","copy","复制","Copy",async()=>{
        await navigator.clipboard.writeText(editor.value);
        report(local("已复制","Copied"));
    });
    add("pin","ding","贴在屏幕上","Pin on screen",()=>{
        const text=editor.value;
        if(!text.trim()) return;
        pin(text===binding?.text?binding:{text,displayParts:[editedPart(text)]});
        back();
    });
    add("insert","draw","写回","Insert",()=>insert(editor.value));
    const exact=add("exact","formula","精确值","Exact",()=>evaluate());
    const decimals=document.createElement("input");
    decimals.type="number";
    decimals.min="0";decimals.max="14";
    decimals.title=local("小数位数","Decimal places");
    decimals.setAttribute("aria-label",decimals.title);
    panel.append(decimals);
    const reset=()=>{decimals.value=String(decimalPlaces(preferences()));};
    decimals.onchange=async()=>{
        try {await save({calculatorDecimalPlaces:precision()});}
        catch(error) {reset();report(error.message);}
    };
    const decimal=add("decimal","number","小数","Decimal",()=>evaluate(precision()));
    add("back","down","返回批注","Back to annotation",back);
    assertGroup("result",panel);
    function precision() {
        const n=decimals.valueAsNumber;
        if(!Number.isInteger(n)||n<0||n>14) throw Error(local("小数位数应在 0–14 之间","Choose 0–14 decimal places"));
        return n;
    }
    function editedPart(text) {
        return /\\[a-zA-Z]+/.test(text)?{text,latex:text}:{text};
    }
    const tr=text=>local(text,{"正在排版公式…":"Typesetting…","公式无法排版":"Could not typeset this formula"}[text]||text);
    function showPreview(parts) {
        preview.replaceChildren(...parts.map(part=>resultPreview(part,typeset,tr)));
        preview.hidden=!parts.length;
    }
    editor.oninput=()=>{
        epoch++;
        clearTimeout(timer);
        timer=setTimeout(()=>showPreview(editor.value?[editedPart(editor.value)]:[]),190);
    };
    async function evaluate(places) {
        const source=editor.value.trim();
        const now=++epoch;
        const output=await calculate(source,places);
        if(now!==epoch || panel.hidden) return;
        clearTimeout(timer);
        editor.value=output;
        showPreview([editedPart(output)]);
        report(source+" = "+output);
    }
    function close() {
        clearTimeout(timer);
        epoch++;
        binding=undefined;
        panel.hidden=true;
    }
    function open(text,op,{canFill=false,canCalculate=true}={}) {
        close();
        reset();
        editor.value=text;
        binding=op;
        write.hidden=!canFill;
        for(const el of [exact,decimal,decimals]) visible(el,canCalculate);
        showPreview(op?.displayParts || (text?[editedPart(text)]:[]));
        editor.rows=Math.max(2,Math.min(7,text.split("\n").length));
        panel.hidden=false;
    }
    return {editor,panel,open,close,reset};
}

export function decimalPlaces(preferences) {
    return preferences.calculatorDecimalPlaces ?? 3;
}

// Keep this separate from the transient controls. Each card closes over its
// own source and answer mapping even after another recognition has completed.
export function resultRack(container,english=false) {
    const rack=document.createElement("aside");
    const refresh=new WeakMap();
    const translate=text=>english?({"复制":"Copy","复制全部":"Copy all","填入":"Fill","填入答题框，不提交答案":"Fill without submitting",
        "已复制到剪贴板":"Copied","复制失败":"Copy failed","编辑":"Edit","写回":"Insert","移除":"Dismiss",
        "正在排版公式…":"Typesetting…","公式无法排版":"Could not typeset this formula"}[text]||text):text;
    rack.className="inkResults";
    rack.setAttribute("aria-label",english?"Recognition results":"识别结果");
    rack.setAttribute("aria-live","polite");
    container.append(rack);
    function pin({text, displayParts, parts=[text], typeset, fill, fillPart, edit, insert}) {
        if(!text.trim()) return;
        const slot=document.createElement("div");
        const values=displayParts || parts.map(text=>({text}));
        const preview=part=>resultPreview(part,typeset,translate);
        const multiple=values.length>1;
        const rows=multiple?values.map((part,i)=>({preview:preview(part),
            fill:fillPart?()=>fillPart(i):undefined})):undefined;
        const relabel=captureResultSlot(slot,multiple?document.createElement("span"):preview(values[0]),
            values.map(part=>part.text),index=>navigator.clipboard.writeText(
                index===undefined?text:values[index].text),fill,translate,rows);
        const actions=document.createElement("div");
        actions.className="inkPinActions";
        const add=(title,icon,run)=>{
            const b=document.createElement("button");
            b.type="button";
            b.dataset.label=title;
            b.textContent=translate(title);
            toolIcon(b,icon);
            b.addEventListener("click",e=>{if(e.isTrusted) run();});
            actions.append(b);
        };
        if(edit) add("编辑","draw",edit);
        if(insert) add("写回","paste",insert);
        add("移除","close",()=>slot.remove());
        const labels=()=>{
            relabel();
            for(const button of actions.children) {
                button.title=translate(button.dataset.label);
                button.setAttribute("aria-label",button.title);
            }
            for(const button of slot.querySelectorAll(".ac-fill-result")) toolIcon(button,"paste");
            if(multiple) {
                const copyAll=slot.querySelector(".ac-capture-result");
                copyAll.textContent=translate("复制全部");
                toolIcon(copyAll,"copy");
            }
        };
        refresh.set(slot,labels);
        labels();
        slot.append(actions);
        rack.prepend(slot);
        rack.scrollTop=0;
    }
    return {pin,clear:()=>rack.replaceChildren(),rack,setEnglish(value){
        english=value;
        rack.setAttribute("aria-label",english?"Recognition results":"识别结果");
        for(const slot of rack.children) refresh.get(slot)?.();
    }};
}

const englishLabels=["Automatic ($ math)","Plain text","Markdown text","Inline math ($…$)","Calculator","Calculator (CAS)","Calculate (decimals)","Raw LaTeX","Math Academy","Markdown math","Mermaid"];
export function formatChooser(pane,{preferences,save,submit=false,english=false,formats,confirm,run,cancel,report}) {
    pane.replaceChildren();
    const select=recognitionFormats(pane,{preferences,save,submit,english,formats});
    const action=(title,perform)=>{
        const button=document.createElement("button");
        button.type="button";
        button.textContent=title;
        button.addEventListener("click",async event=>{
            if(!event.isTrusted || button.disabled) return;
            button.disabled=true;
            try {await perform();}
            catch(error) {report(error.message);}
            finally {button.disabled=false;}
        });
        pane.append(button);
        return button;
    };
    action(confirm,()=>run(select.value)).className="primary";
    if(!submit) {
        const label=document.createElement("label");
        const exit=document.createElement("input");
        exit.type="checkbox";
        exit.checked=!!preferences.exitAfterRecognition;
        exit.addEventListener("change",async()=>{
            exit.disabled=true;
            try {await save({exitAfterRecognition:exit.checked});}
            catch(error) {exit.checked=!exit.checked;report(error.message);}
            finally {exit.disabled=false;}
        });
        label.append(exit,english?"Exit after recognition":"识别后自动退出");
        pane.append(label);
    }
    action(english?"Back to annotation":"返回批注",cancel);
    return select;
}

export function recognitionFormats(pane,{preferences,save,submit=false,english=false,formats=submit?webAnswerModes:outputFormats}) {
    const select=document.createElement("select");
    select.setAttribute("aria-label",english?"Output format":"识别类型");
    for(const format of formats) {
        let label=formatLabel(format,submit);
        if(english) label=submit && format==="latex"?"Standard formula":englishLabels[outputFormats.indexOf(format)];
        select.add(new Option(label,format));
    }
    const preferred=formats.includes(preferences.outputFormat)?preferences.outputFormat:"latex";
    select.value=submit?"latex":preferred;
    pane.append(select);
    if(!submit) {
        const button=document.createElement("button");
        button.type="button";
        button.textContent=english?"Save as default":"保存为默认";
        const status=document.createElement("output");
        status.setAttribute("role","status");
        pane.append(button,status);
        bindDefaultFormat(select,button,status,preferred,async format=>{
            await save({outputFormat:format});
            return format;
        },text=>english?"Default saved":text);
    }
    return select;
}
