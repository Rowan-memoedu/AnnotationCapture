// One controller for the extension, the site and the isolated editor.
// Leave the entire drawing surface available. Only the small grab tab handles taps.
export function edgeTab(edge,label) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "inkEdgeTab";
    tab.title = label;
    tab.setAttribute("aria-label", label);
    tab.setAttribute("aria-expanded","false");
    tab.dataset.edge=edge;
    return tab;
}
export function edgeTray(tray, edge, label) {
    const tab=edgeTab(edge,label);
    tray.classList.add("inkEdgeTray");
    tray.dataset.edge = edge;
    tray.before(tab);
    // Match the capture toolbar's icon-only face. Keep the label outside the
    // strip, so it never changes the hit target or covers a secondary tool.
    const hint=document.createElement("div");
    hint.className="inkHoverLabel";
    hint.hidden=true;
    hint.setAttribute("aria-hidden","true");
    tray.after(hint);
    let hoverTimer, described, savedTitle;
    function clearHint() {
        clearTimeout(hoverTimer);
        if(described && !described.title && savedTitle) described.title=savedTitle;
        described=undefined;
        hint.hidden=true;
    }
    function describe(event) {
        const button=event.target.closest?.("button.inkTool");
        if(!button || button===described || event.pointerType==="touch") return;
        clearHint();
        described=button;
        savedTitle=button.title;
        button.removeAttribute("title");
        hoverTimer=setTimeout(()=>{
            if(!button.getClientRects().length || !tray.hasAttribute("data-revealed") ||
                !button.matches(":hover,:focus-visible")) return clearHint();
            const box=button.getBoundingClientRect(), pos=tray.getBoundingClientRect();
            hint.textContent=savedTitle || button.getAttribute("aria-label");
            hint.hidden=false;
            const w=hint.offsetWidth, h=hint.offsetHeight;
            hint.style.left=Math.max(5,Math.min(innerWidth-w-5,box.left+(box.width-w)/2))+"px";
            const flyout=tray.querySelector(".inkFlyout:not([hidden]) .inkPreferences:not([hidden])") ||
                tray.querySelector(".inkFlyout:not([hidden])");
            hint.style.top=Math.max(4,Math.min(innerHeight-h-4,edge==="top"?(flyout?.getBoundingClientRect().bottom ?? pos.bottom)+6:
                Math.min(pos.top,box.top,tray.querySelector(".inkShelf:not([hidden]),.whiteboardShapeOptions:not([hidden])")?.getBoundingClientRect().top??Infinity)-h-6))+"px";
        },event.type==="focusin"?0:320);
    }
    tray.addEventListener("pointerover",describe);
    tray.addEventListener("focusin",describe);
    tray.addEventListener("pointerout",e=>{if(!(e.relatedTarget instanceof Node) || !described?.contains(e.relatedTarget)) clearHint();});
    tray.addEventListener("focusout",clearHint);
    tray.addEventListener("pointerdown",clearHint);
    let timer, canvasAway = false, keyboard = false;
    function set(open) {
        clearTimeout(timer);
        timer=undefined;
        canvasAway=false;
        if(!open) {
            clearHint();
            if(tray.hasAttribute("data-revealed")) tray.dispatchEvent(new Event("inktrayhide"));
        }
        tray.toggleAttribute("data-revealed", open);
        tab.setAttribute("aria-expanded", String(open));
    }
    function near(value, inCanvas = false) {
        if (value) set(true);
        else {
            canvasAway ||= inCanvas;
            if(timer || !tray.hasAttribute("data-revealed")) return;
            timer = setTimeout(() => {
                timer=undefined;
                const editing = tray.querySelector("textarea:focus, input:focus:not([type=color],[type=range]), select:focus");
                // Chromium can keep :hover on a host shelf after the pointer
                // has already moved inside a different browsing context.
                const overTools = !canvasAway && (tab.matches(":hover") || tray.matches(":hover"));
                if (!overTools && !editing && !(keyboard && !canvasAway && tray.matches(":focus-within"))) set(false);
                canvasAway=false;
            }, 180);
        }
    }
    tab.addEventListener("pointerenter", e => { if (!e.buttons && e.pointerType !== "touch") near(true); });
    tab.addEventListener("pointerleave", () => near(false));
    tab.addEventListener("click", () => { set(true); tray.querySelector("button:enabled")?.focus({preventScroll:true}); });
    tray.addEventListener("pointerenter", () => near(true));
    tray.addEventListener("pointermove", () => {clearTimeout(timer);timer=undefined;canvasAway=false;});
    tray.addEventListener("pointerleave", e => { if (e.pointerType !== "touch") near(false); });
    tray.addEventListener("pointerdown", () => { keyboard = false; });
    tray.addEventListener("keydown", () => { keyboard = true; });
    tray.addEventListener("focusin", e => {
        keyboard = e.target.matches(":focus-visible");
        near(true);
    });
    tray.addEventListener("focusout", () => near(false));
    set(false);
    return { near, hide: () => set(false) };
}

export function watchInkEdges(bottom, top) {
    const move = e => {
        // A captured stroke can cross either edge without opening a panel under the pen.
        if (e.buttons || e.pointerType === "touch") return;
        const edge=e.target.closest?.(".inkEdgeTray,.inkEdgeTab")?.dataset.edge;
        const y = e.clientY;
        const next = edge || (y <= 32 ? "top" : y >= innerHeight - 32 ? "bottom" : "");
        bottom.near(next === "bottom",true);
        top(next === "top", true);
    };
    const leave = () => {
        bottom.near(false);
        top(false);
    };
    document.addEventListener("pointermove", move, true);
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("blur", leave);
}
