// An all-sites grant need not initialize the drawing engine before it is used.
// Keep Alt+W available in existing profiles with an unassigned browser command.
(() => {
    const key=Symbol.for("annotation.whiteboard.shortcut");
    if(globalThis[key]) return;
    const life=new AbortController();
    const stop=()=>{
        life.abort();
        chrome.runtime?.onMessage?.removeListener(disable);
        delete globalThis[key];
    };
    function disable(message) {
        if(message?.board==="disable-global") stop();
    }
    globalThis[key]=stop;
    chrome.runtime.onMessage.addListener(disable);
    window.addEventListener("keydown",event=>{
        if(!chrome.runtime?.id) {stop();return;}
        if(globalThis[Symbol.for("annotation.whiteboard.host")] || !event.isTrusted || event.isComposing ||
            !event.altKey || event.shiftKey || event.ctrlKey || event.metaKey || event.code!=="KeyW") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if(!event.repeat) void chrome.runtime.sendMessage({scope:"whiteboard",action:"shortcut",until:Date.now()+1500}).catch(()=>{});
    },{signal:life.signal,capture:true});
})();
