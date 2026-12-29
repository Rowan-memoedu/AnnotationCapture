export {toolStrip} from "../renderer/annotation/toolStrip";
import {bindDefaultFormat,formatLabel} from "../renderer/annotation/recognitionControls";
import {outputFormats,submitTools} from "../../lib/annotation";
import {toolIcon} from "../renderer/annotation/toolIcons";
import {resultPreview} from "./result-card";
export {toolIcon};
export {recognitionCard, recognitionRequest, resultPreview} from "./result-card";
export {submitTools};
import {captureResultSlot} from "../renderer/annotation/captureResult";

// One entry tree, independent of what happens after OCR. The preference
// shelf is a child of the popover, so crossing its bridge keeps the tray open.
const scopes=Object.freeze(["region","full"]);
const choices=Object.freeze(["calculatorCas","calculatorDecimal"]);
function actionFlyout(strip,trigger,name,local,report,start) {
    const root=trigger.closest(".inkEdgeTray");
    const pane=document.createElement("div"), submenu=document.createElement("div");
    pane.className="inkFlyout";
    pane.dataset.inkGroup=name;
    submenu.className="inkPreferences";
    submenu.hidden=true;
    root.append(pane);
    let owner;
    const position=()=>{
        const bar=root.getBoundingClientRect(), box=trigger.getBoundingClientRect();
        const bounds=root.parentElement.getBoundingClientRect();
        const center=box.left+box.width/2;
        pane.style.setProperty("--ink-limit",Math.max(0,bounds.width-16)+"px");
        const left=Math.max(bounds.left+8,Math.min(center-pane.offsetWidth/2,bounds.right-pane.offsetWidth-8));
        pane.style.left=left-bar.left-root.clientLeft+"px";
        pane.style.top=trigger.parentElement.getBoundingClientRect().bottom-bar.top+13+"px";
        pane.style.setProperty("--ink-tip",center-left-pane.clientLeft+"px");
    };
    const close=()=>{
        owner?.setAttribute("aria-expanded","false");
        owner=undefined;
        // Both hosts observe visibility to reposition controls. An unchanged
        // hidden attribute would schedule another observer pass indefinitely.
        if(!submenu.hidden) submenu.hidden=true;
    };
    strip.extend(trigger,pane,false,()=>{
        position();
        const observer=new ResizeObserver(position);
        for(const item of [pane,root,root.parentElement]) observer.observe(item);
        return ()=>{observer.disconnect();close();};
    });
    const expand=button=>{
        if(button.disabled || pane.hidden || submenu.hidden && !submenu.querySelector("button:not([hidden])")) return;
        close();
        owner=button;
        button.setAttribute("aria-expanded","true");
        submenu.hidden=false;
        submenu.style.setProperty("--ink-tip",button.offsetLeft+button.offsetWidth/2+"px");
        submenu.setAttribute("aria-label",button.getAttribute("aria-label"));
    };
    const branch=(scope,icon,label)=>{
        const button=command(pane,scope,icon,label,()=>start(name,scope),report);
        button.setAttribute("aria-expanded","false");
        button.addEventListener("pointerenter",e=>{if(e.pointerType!=="touch") expand(button);});
        button.addEventListener("pointerdown",e=>{
            if(e.pointerType!=="touch" || owner===button) return;
            expand(button);
            if(owner===button) button.addEventListener("click",e=>{
                if(e.pointerType==="touch") {e.preventDefault();e.stopImmediatePropagation();}
            },{once:true,capture:true});
        });
        button.addEventListener("focus",()=>{if(owner!==button) close();});
        button.addEventListener("keydown",e=>{
            if(e.key!=="ArrowDown" && e.key!=="ArrowRight") return;
            e.preventDefault();
            expand(button);
            submenu.querySelector("button:not([hidden])")?.focus({preventScroll:true});
        });
    };
    branch("region",submitTools.region[0],local("区域识别","Region recognition"));
    branch("full","screen",local("全屏识别","Full-screen recognition"));
    pane.append(submenu);
    submenu.setAttribute("role","group");
    const preference=(format,icon,label)=>{
        const button=command(submenu,format,icon,label,()=>start(name,owner.dataset.inkAction,format),report);
        button.dataset.inkPreference=format;
        delete button.dataset.inkAction;
        return button;
    };
    const cas=preference("calculatorCas","formula","CAS");
    const decimal=preference("calculatorDecimal",submitTools.decimal[0],local("小数识别","Decimal recognition"));
    pane.addEventListener("keydown",e=>{
        if(!owner || e.isComposing || !["Escape","ArrowUp","ArrowLeft"].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        owner.focus({preventScroll:true});
        close();
    });
    const ids=[...submenu.children].map(b=>b.dataset.inkPreference);
    if(ids.join()!==choices.join()) throw Error("Invalid recognition preferences");
    return {pane,update(enabled,calculate,symbolic){
        for(const button of pane.querySelectorAll("[data-ink-action]")) visible(button,enabled);
        visible(cas,calculate && symbolic);
        visible(decimal,calculate);
        if(!calculate || !enabled) close();
    }};
}
export const boardActions = Object.freeze({
    submit:scopes,
    recognize:scopes,
    preferences:choices,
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

export function boardCommands(strip,{submit,recognize,more,local,report,run}) {
    requireEffects(run,["capture","expression","language","settings","export"]);
    const target=document.createElement("select");
    target.setAttribute("aria-label",local("答题框","Answer field"));
    const start=(intent,scope="region",format)=>{
        const button=intent==="submit"?submit:recognize;
        if(button.disabled || button.hidden) return;
        strip.hide();
        return run.capture({intent,scope,format});
    };
    const sending=actionFlyout(strip,submit,"submit",local,report,start);
    const reading=actionFlyout(strip,recognize,"recognize",local,report,start);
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
    }
    function update({canSubmit,canCalculate,canCas=canCalculate}) {
        sending.update(canSubmit,canCalculate,canCas);
        reading.update(true,canCalculate,canCas);
        if(!sending.pane.hidden && !canSubmit) strip.hide();
    }
    return {target,fields,update,start,sending,reading};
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
        const source=editor.value===binding?.text && binding.calculationSource
            ? binding.calculationSource : editor.value.trim();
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
export function formatChooser(pane,{preferences,save,english=false,canCalculate=true,canCas=true,cancel,report}) {
    pane.replaceChildren();
    const select=recognitionFormats(pane,{preferences,save,english,canCalculate,canCas});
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
    const back=document.createElement("button");
    back.type="button";
    back.textContent=english?"Back to annotation":"返回批注";
    back.onclick=cancel;
    pane.append(back);
    return select;
}

export function recognitionFormats(pane,{preferences,save,english=false,canCalculate=true,canCas=true,initial}) {
    const formats=outputFormats.filter(f=>!f.startsWith("calculator") || canCalculate && (f!=="calculatorCas" || canCas));
    const select=document.createElement("select");
    select.setAttribute("aria-label",english?"Output format":"识别类型");
    for(const format of formats) {
        const label=english?englishLabels[outputFormats.indexOf(format)]:formatLabel(format,false);
        select.add(new Option(label,format));
    }
    const preferred=formats.includes(preferences.outputFormat)?preferences.outputFormat:"latex";
    select.value=formats.includes(initial)?initial:preferred;
    pane.append(select);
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
    return select;
}
