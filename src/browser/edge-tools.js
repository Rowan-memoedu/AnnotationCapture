// One controller for the extension, the site and the isolated editor.
// Leave the entire drawing surface available. Only the small grab tab handles taps.
export function edgeTray(tray, edge, label) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "inkEdgeTab";
    tab.title = label;
    tab.setAttribute("aria-label", label);
    tray.classList.add("inkEdgeTray");
    tab.dataset.edge = tray.dataset.edge = edge;
    tray.before(tab);
    let timer, keyboard = false;
    function set(open) {
        clearTimeout(timer);
        tray.toggleAttribute("data-revealed", open);
        tab.setAttribute("aria-expanded", String(open));
    }
    function near(value) {
        clearTimeout(timer);
        if (value) set(true);
        else timer = setTimeout(() => {
            const editing = tray.querySelector("textarea:focus, input:focus:not([type=color],[type=range]), select:focus");
            if (!tray.matches(":hover") && !editing && !(keyboard && tray.matches(":focus-within"))) set(false);
        }, 180);
    }
    tab.addEventListener("pointerenter", e => { if (!e.buttons && e.pointerType !== "touch") near(true); });
    tab.addEventListener("pointerleave", () => near(false));
    tab.addEventListener("click", () => { set(true); tray.querySelector("button:enabled")?.focus({preventScroll:true}); });
    tray.addEventListener("pointerenter", () => near(true));
    tray.addEventListener("pointerleave", () => near(false));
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
    let last;
    const move = e => {
        // A captured stroke can cross either edge without opening a panel under the pen.
        if (e.buttons || e.pointerType === "touch") return;
        const y = e.clientY;
        const next = y <= 32 ? "top" : y >= innerHeight - 32 ? "bottom" : "";
        if (next === last) return;
        last = next;
        bottom.near(next === "bottom");
        top(next === "top");
    };
    const leave = () => {
        last = undefined;
        bottom.near(false);
        top(false);
    };
    document.addEventListener("pointermove", move, true);
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("blur", leave);
}
