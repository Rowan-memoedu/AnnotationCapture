// The page runs its own click, mousedown and select handlers. Cut native
// hit-test openings in the drawing iframe instead of synthesizing site events.
const controls=[
    "button","a[href]","select","summary","input:is([type=button],[type=submit],[type=reset],[type=radio],[type=checkbox],[type=range])",
    "label:has(input:is([type=radio],[type=checkbox]))",
    '[role=button]','[role=link]','[role=radio]','[role=checkbox]','[role=combobox]','[role=option]',
    '[role=switch]','[role=menuitem]','[role=menuitemradio]','[role=menuitemcheckbox]','[role=listbox]','[role=tab]','[role=slider]',
    ".questionWidget-choiceLetterCircle",".choiceLetterCircle",".questionWidget-submitButton",".submitButton",
    ".selectList",".selectListFrame",".selectListOption",'[class*="selectListOption"]',
    '[id^="stepButton-"]','#progressBarPreviousButton','#progressBarNextButton','#exitButton',
    '.continueButton','[id^="continueButton"]','[id^="stepContinueButton-"]'
].join(",");
const writing='input:not([type=button],[type=submit],[type=reset],[type=radio],[type=checkbox],[type=range],[type=hidden]),textarea,[contenteditable]:not([contenteditable=false]),[role=textbox],.mq-editable-field,.questionWidget-codeEditor';

function bounds(element,view) {
    if(element.closest("[hidden],[inert]")) return [];
    const style=getComputedStyle(element);
    if(style.visibility!=="visible" || style.pointerEvents==="none" || Number(style.opacity)===0 ||
        element.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false) return [];
    return [...element.getClientRects()].map(rect=>({
        left:Math.max(0,rect.left-view.left),top:Math.max(0,rect.top-view.top),
        right:Math.min(view.width,rect.right-view.left),bottom:Math.min(view.height,rect.bottom-view.top),
    })).filter(rect=>rect.right>rect.left && rect.bottom>rect.top);
}

// Decompose overlapping openings into disjoint rectangles. Even-odd clipping
// must not accidentally restore the canvas where two controls overlap.
export function interactionClip(width,height,openings,protectedFields) {
    if(!openings.length) return "";
    const cuts=[...new Set([...openings,...protectedFields].flatMap(rect=>[rect.left,rect.right]))].sort((a,b)=>a-b);
    let path=`M0 0 H${width} V${height} H0 Z`;
    for(let i=1;i<cuts.length;i++) {
        const left=cuts[i-1],right=cuts[i];
        const allowed=openings.filter(rect=>rect.left<right && rect.right>left);
        if(!allowed.length) continue;
        const blocked=protectedFields.filter(rect=>rect.left<right && rect.right>left);
        const vertical=[...new Set([...allowed,...blocked].flatMap(rect=>[rect.top,rect.bottom]))].sort((a,b)=>a-b);
        let start;
        for(let j=1;j<vertical.length;j++) {
            const top=vertical[j-1],bottom=vertical[j];
            const covers=rect=>rect.top<bottom && rect.bottom>top;
            if(allowed.some(covers) && !blocked.some(covers)) {
                start??=top;
            } else if(start!==undefined) {
                path+=` M${left} ${start} H${right} V${top} H${left} Z`;
                start=undefined;
            }
        }
        if(start!==undefined) path+=` M${left} ${start} H${right} V${vertical.at(-1)} H${left} Z`;
    }
    return `path(evenodd, "${path}")`;
}

export function pageInteractionTargets(host, extra = []) {
    const targets=new Set(document.querySelectorAll(controls));
    for(const label of document.querySelectorAll("label[for]"))
        if(label.control?.matches("input:is([type=radio],[type=checkbox])")) targets.add(label);
    // Native completion controls can be generated without a class, role or
    // inline handler attribute. Their independent pointer region is the cue.
    for(const element of document.querySelectorAll("div,span,td,tr,[onclick],[onmousedown]")) {
        if(host.contains(element)) continue;
        if(getComputedStyle(element).cursor==="pointer" &&
            getComputedStyle(element.parentElement).cursor!=="pointer") targets.add(element);
    }
    const fields=[...document.querySelectorAll(writing)];
    for(const target of targets) {
        if(host.contains(target) || target.closest(writing) || target.querySelector(writing)) targets.delete(target);
    }
    for(const target of extra) if(!host.contains(target)) targets.add(target);
    return {targets,fields};
}

export function pageInteractionClip(host, view, extra = [], direct = true, interactive) {
    const {targets,fields}=interactive || (direct?pageInteractionTargets(host,extra):{targets:extra,fields:[]});
    return interactionClip(view.width,view.height,
        [...(direct?targets:extra)].flatMap(element=>bounds(element,view)),
        direct?fields.flatMap(element=>bounds(element,view)):[]);
}

export function academyInteraction(host,signal,onControl) {
    let frame,active=false,raf=0,targets=new Set();
    const observed=new Set();
    const resize=new ResizeObserver(()=>schedule());
    function schedule() {
        if(active && !raf) raf=requestAnimationFrame(()=>{raf=0;refresh();});
    }
    function refresh() {
        if(!active || !frame || !frame.isConnected) return;
        const view=frame.getBoundingClientRect();
        if(!view.width || !view.height) return;
        const interactive=pageInteractionTargets(host);
        const {fields}=interactive;
        targets=interactive.targets;
        const next=new Set([...targets,...fields]);
        for(const element of observed) if(!next.has(element)) {resize.unobserve(element);observed.delete(element);}
        for(const element of next) if(!observed.has(element)) {resize.observe(element);observed.add(element);}
        frame.style.clipPath=pageInteractionClip(host,view,[],true,interactive);
    }
    function set(next,enabled) {
        if(frame && (!enabled || frame!==next)) frame.style.removeProperty("clip-path");
        frame=next;active=enabled && !!next;
        if(active) refresh();
        else {
            cancelAnimationFrame(raf);raf=0;
            resize.disconnect();observed.clear();targets.clear();
        }
    }
    function guard(event) {
        if(!active || !event.isTrusted || event.composedPath().includes(host)) return;
        // The separately mounted MA XP/pen launcher remains interactive.
        if(event.composedPath().some(el=>el.id==="annotationcapture-daily-xp")) return;
        const target=event.target;
        if(event.type==="selectstart" || target.closest?.(writing) ||
            ![...targets].some(element=>element.contains(target))) {
            event.preventDefault();
            event.stopImmediatePropagation();
        } else if(event.type==="pointerdown" || event.type==="click") onControl();
    }
    for(const type of ["pointerdown","mousedown","click","selectstart"])
        document.addEventListener(type,guard,{capture:true,signal});
    for(const type of ["scroll","resize","transitionend","animationend","pointerup"])
        window.addEventListener(type,schedule,{capture:true,passive:true,signal});
    signal.addEventListener("abort",()=>set(undefined,false),{once:true});
    return {set,schedule};
}
