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
export function actionFlyout(strip, trigger, {local, preferences, save, report, region, decimal}) {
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
    return {pane,area,round,settings,add,option};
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
