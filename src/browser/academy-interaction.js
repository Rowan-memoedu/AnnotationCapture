// The page runs its own click, mousedown and select handlers. Cut native
// hit-test openings in the input surface instead of synthesizing site events.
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
    const rects=[...element.getClientRects()].filter(rect=>rect.bottom>view.top && rect.top<view.top+view.height &&
        rect.right>view.left && rect.left<view.left+view.width);
    if(!rects.length) return [];
    if(element.closest("[hidden],[inert]")) return [];
    const style=getComputedStyle(element);
    if(style.visibility!=="visible" || style.pointerEvents==="none" || Number(style.opacity)===0 ||
        element.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false) return [];
    return rects.map(rect=>({
        left:Math.max(0,rect.left-view.left),top:Math.max(0,rect.top-view.top),
        right:Math.min(view.width,rect.right-view.left),bottom:Math.min(view.height,rect.bottom-view.top),
    })).filter(rect=>rect.right>rect.left && rect.bottom>rect.top);
}

// Decompose overlapping openings into disjoint rectangles. Even-odd clipping
// must not accidentally restore the canvas where two controls overlap.
export function interactionClip(width,height,openings,protectedFields,onlyOpenings=false) {
    if(!openings.length) return onlyOpenings?'path(evenodd, "M0 0 Z")':"";
    const cuts=[...new Set([...openings,...protectedFields].flatMap(rect=>[rect.left,rect.right]))].sort((a,b)=>a-b);
    let path=onlyOpenings?"":`M0 0 H${width} V${height} H0 Z`;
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
    return `path(evenodd, "${path||"M0 0 Z"}")`;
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
    let board,frame,active=false,passing=false,raf=0,targets=new Set(),reserved=[],pen;
    let direct=false,dirty=true,fields=[],banners=[];
    const observed=new Set();
    const resize=new ResizeObserver(()=>schedule());
    function schedule() {
        if(active && !raf) raf=requestAnimationFrame(()=>{raf=0;refresh();});
    }
    function invalidate() {
        dirty=true;
        schedule();
    }
    function refreshTools(view=frame.getBoundingClientRect()) {
        // Retain a small visible region under the host's edge tab while the
        // tray is closed. Chromium otherwise throttles the editor's frame.
        const tab={left:Math.max(0,view.width/2-34),right:Math.min(view.width,view.width/2+34),top:Math.max(0,view.height-18),bottom:view.height};
        frame.style.clipPath=interactionClip(view.width,view.height,[tab,...reserved],[],true);
    }
    function discover(view) {
        dirty=false;
        ({targets,fields}=direct?pageInteractionTargets(host):{targets:new Set(),fields:[]});
        // MA lessons use #header. The dashboard can have overlapping fixed
        // bars with generated IDs, and some layouts use sticky navigation.
        const candidates=new Set(document.querySelectorAll("#header,header,nav,[role=banner],[role=navigation]"));
        for(const x of [.25,.5,.9]) for(const y of [1,16,48])
            for(const node of document.elementsFromPoint(view.width*x,y)) candidates.add(node);
        banners=[...candidates].filter(node=>node!==host && !host.contains(node) &&
            ["fixed","sticky"].includes(getComputedStyle(node).position));
        const next=new Set([...targets,...fields,...banners]);
        for(const element of observed) if(!next.has(element)) {resize.unobserve(element);observed.delete(element);}
        for(const element of next) if(!observed.has(element)) {resize.observe(element);observed.add(element);}
    }
    function refresh() {
        if(!active || !frame || !frame.isConnected) return;
        const view=frame.getBoundingClientRect();
        if(!view.width || !view.height) return;
        if(dirty) discover(view);
        const covers=[];
        for(const banner of banners) {
            const box=banner.getBoundingClientRect();
            if(box.bottom<=view.top || box.width<view.width/2 || box.height>view.height/3 ||
                box.top>view.top+view.height/4) continue;
            const style=getComputedStyle(banner);
            if(style.visibility!=="visible" || Number(style.opacity)===0 ||
                (style.position==="sticky" && box.top>view.top+(parseFloat(style.top)||0)+1)) continue;
            covers.push({left:Math.max(0,box.left-view.left),top:Math.max(0,box.top-view.top),
                right:Math.min(view.width,box.right-view.left),bottom:Math.min(view.height,box.bottom-view.top)});
        }
        // Only the ink goes behind navigation. The edge tabs and trays stay
        // fixed and clickable; controls in the scrolling content never mask ink.
        // The document-local surface captures gestures across native control
        // openings. The iframe receives input only at its own toolbar.
        const hit=interactionClip(view.width,view.height,
            [...targets].flatMap(element=>bounds(element,view)),
            fields.flatMap(element=>bounds(element,view)));
        board.layer.style.clipPath=interactionClip(view.width,view.height,covers,[]);
        board.surface.style.clipPath=hit;
        refreshTools(view);
    }
    function set(next,enabled,pass=false,clicks=true) {
        if(frame && (!enabled || board!==next)) {
            frame.style.removeProperty("clip-path");
            if(board===next) frame.style.pointerEvents=pass?"none":"auto";
            board.surface.hidden=true;
            board.layer.style.removeProperty("clip-path");
            if(pen!==undefined) board.remotePointer({type:"pointercancel",pointerId:pen});
            pen=undefined;
        }
        if(board!==next) reserved=next?.toolBounds||[];
        board=next;frame=next?.iframe;active=enabled && !!frame;passing=pass;
        direct=clicks;dirty=true;
        if(active) {
            if(passing && pen!==undefined) {
                board.remotePointer({type:"pointercancel",pointerId:pen});
                pen=undefined;
            }
            board.surface.hidden=passing;
            frame.style.pointerEvents="auto";
            refresh();
        }
        else {
            cancelAnimationFrame(raf);raf=0;
            resize.disconnect();observed.clear();targets.clear();fields=[];banners=[];
        }
    }
    function tools(next,rects) {
        if(board!==next) return;
        reserved=rects;
        if(active) refreshTools();
    }
    function forward(event) {
        board.forwardPointer(event);
    }
    function guard(event) {
        if(!active || passing || !event.isTrusted || event.composedPath().includes(host)) return;
        // The separately mounted MA XP/pen launcher remains interactive.
        if(event.composedPath().some(el=>el.id==="annotationcapture-daily-xp")) return;
        const target=event.target;
        // Native mouse/touch clicks still reach the original controls. Pen
        // gestures beginning in an opening belong to the drawing editor.
        if(event.type==="pointerdown" && event.pointerType==="pen" && event.button===0) {
            pen=event.pointerId;
            target.setPointerCapture(pen);
            forward(event);
        } else if(event.pointerId===pen && ["pointermove","pointerup","pointercancel","lostpointercapture"].includes(event.type)) {
            if(event.type==="lostpointercapture") board.remotePointer({type:"pointercancel",pointerId:pen});
            else forward(event);
            if(event.type!=="pointermove") pen=undefined;
        } else if(event.type!=="click" || event.pointerType!=="pen") {
            if(!["pointerdown","mousedown","click","selectstart"].includes(event.type)) return;
            if(event.type!=="selectstart" && !target.closest?.(writing) &&
                [...targets].some(element=>element.contains(target))) {
                if(event.type==="pointerdown" || event.type==="click") onControl();
                return;
            }
        }
        event.preventDefault();
        event.stopImmediatePropagation();
    }
    for(const type of ["pointerdown","pointermove","pointerup","pointercancel","lostpointercapture","mousedown","click","selectstart"])
        document.addEventListener(type,guard,{capture:true,signal});
    for(const type of ["transitionend","animationend","pointerup"])
        window.addEventListener(type,invalidate,{capture:true,passive:true,signal});
    signal.addEventListener("abort",()=>set(undefined,false),{once:true});
    return {set,schedule,tools,invalidate};
}
