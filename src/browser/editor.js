import {wheel} from "./anchors";
import {inkJournal} from "./journal";
export const rpc=async (action,message={})=>{
    const reply=await chrome.runtime.sendMessage({scope:"whiteboard",action,...message});
    if(!reply || reply.error) throw Error(reply?.error || "白板连接中断，请先导出原稿再刷新");
    return reply.result;
};
export function createEditor(mode,container,host,events) {
    const iframe = document.createElement("iframe");
    const mirror = document.createElement("canvas");
    mirror.className="inkMirror";
    mirror.hidden=true;
    mirror.setAttribute("aria-hidden","true");
    const display=mirror.getContext("bitmaprenderer");
    const surface=document.createElement("div");
    surface.className="inkInput";
    surface.hidden=true;
    // randomUUID is limited to secure contexts. HTTP pages also support
    // cryptographically strong random bytes in the isolated world.
    const ticket=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,"0")).join("");
    const channel=new MessageChannel();
    const port=channel.port1;
    let captured;
    function sendPointer(event) {
        const view=iframe.getBoundingClientRect();
        const pack=sample=>({type:event.type,pointerId:event.pointerId,pointerType:event.pointerType,
            clientX:sample.clientX-view.left,clientY:sample.clientY-view.top,button:event.button,
            buttons:event.buttons,pressure:sample.pressure,shiftKey:event.shiftKey,detail:event.detail});
        const samples=event.type==="pointermove"?event.getCoalescedEvents?.():null;
        for(const sample of samples?.length?samples:[event]) port.postMessage({remotePointer:pack(sample)});
    }
    surface.addEventListener("pointerdown",event=>{
        if(!event.isTrusted || captured!==undefined || event.button!==0) return;
        captured=event.pointerId;
        surface.setPointerCapture(captured);
        event.preventDefault();
        sendPointer(event);
    });
    surface.addEventListener("pointermove",event=>{
        if(!event.isTrusted) return;
        if(!event.buttons && event.pointerType!=="touch") events.edgeMove?.(event.clientY);
        if(captured===undefined || captured===event.pointerId) sendPointer(event);
    });
    for(const type of ["pointerup","pointercancel","lostpointercapture"]) surface.addEventListener(type,event=>{
        if(event.pointerId!==captured) return;
        captured=undefined;
        if(type==="lostpointercapture") port.postMessage({remotePointer:{type:"pointercancel",pointerId:event.pointerId}});
        else sendPointer(event);
    });
    surface.addEventListener("dblclick",sendPointer);
    surface.addEventListener("wheel",event=>{
        if(event.ctrlKey || event.metaKey || captured!==undefined) return;
        event.preventDefault();
        const unit=event.deltaMode===1?16:event.deltaMode===2?innerHeight:1;
        wheel({x:event.clientX,y:event.clientY,dx:event.deltaX*unit,dy:event.deltaY*unit},host);
    },{passive:false});
    const origin=chrome.runtime.getURL("").replace(/\/$/,"");
    const pending=new Map();
    let id=0,page,active=false,selected=false,mirroring=false,mirrorFailed=false,toolBounds=[];
    let ready,fail;
    const connected=new Promise((resolve,reject)=>{ready=resolve;fail=reject;});
    // Loading the extension document can be deferred on a busy browser,
    // especially immediately after reload. Time the load separately from RPC.
    const expired=()=>{
        window.removeEventListener("message",offer);
        fail(Error("白板未能启动，请检查页面权限或更新扩展"));
    };
    let timeout=setTimeout(expired,60000);
    const call=(command,value)=>new Promise((resolve,reject)=>{
        const op=++id;
        const timer=setTimeout(()=>{pending.delete(op);reject(Error("编辑器超时，请先保留当前页面"));},10000);
        pending.set(op,data=>{
            clearTimeout(timer);
            if(data.failed) reject(Error("未能读取白板或原稿版本不受支持"));
            else resolve(data.result);
        });
        port.postMessage({id:op,command,value});
    });
    const journal=inkJournal({layer:mode==="page",host,message:events.message,missing:events.missing,
        persist:patch=>rpc("save",{page,mode,patch}),
        transform:view=>call("viewport",view).catch(error=>events.message(error.message))});
    function reposition() { if(active && !iframe.hidden) journal.view(); }
    port.onmessage=({data})=>{
        if(data.ready) {clearTimeout(timeout);ready();}
        if(data.id && pending.has(data.id)) {
            pending.get(data.id)(data);
            pending.delete(data.id);
        }
        if(data.change && page) journal.change(data.change);
        if(data.inkScale) journal.scale(data.inkScale);
        if(data.preferences) events.preferences(data.preferences);
        if(typeof data.topEdge==="boolean" && !iframe.hidden) events.topEdge(data.topEdge,data.inCanvas===true);
        if(data.inkBitmap) {
            if(mirroring && !iframe.hidden) {
                if(mirror.width!==data.inkBitmap.width) mirror.width=data.inkBitmap.width;
                if(mirror.height!==data.inkBitmap.height) mirror.height=data.inkBitmap.height;
                display.transferFromImageBitmap(data.inkBitmap);
                mirror.hidden=false;
            } else data.inkBitmap.close();
            port.postMessage({inkBitmapReceived:true});
        }
        if(data.mirrorError && mirroring) {
            mirrorFailed=true;
            events.mirrorFailed?.();
        }
        if(data.toolBounds) {
            toolBounds=data.toolBounds;
            events.toolBounds?.(editor,toolBounds,data.bottomRevealed===true);
        }
        if(data.selection) {selected=!!data.selection.count;events.selection(mode,selected);}
        if(data.wheel) wheel(data.wheel,host);
        if(data.pass!==undefined) events.pass(data.pass);
        if(data.escape) events.close();
        if(data.recognize && !iframe.hidden) events.recognize();
        if(data.annotatePage && !iframe.hidden) events.shortcut();
        if(data.placed!==undefined) events.message(data.placed?"已复制，撤销只影响当前画布":"已取消放置");
    };
    iframe.title=mode==="page"?"全界面批注":"演算白板";
    iframe.className=mode;
    // Keep the frame eligible to load and run while its editor remains
    // invisible and non-interactive during the initial handshake.
    iframe.style.visibility="hidden";
    iframe.style.pointerEvents="none";
    function offer(event) {
        if(event.source!==iframe.contentWindow || event.origin!==origin ||
           event.data?.type!=="annotation-whiteboard:ready-to-connect") return;
        window.removeEventListener("message",offer);
        clearTimeout(timeout);
        timeout=setTimeout(expired,20000);
        iframe.contentWindow.postMessage({type:"annotation-whiteboard:v1",ticket,watch:true,
            overlay:mode==="page",edgeTools:"host",pageAnnotationShortcut:true,
            language:events.language(),referenceViewportWidth:640},chrome.runtime.getURL("/"),[channel.port2]);
    }
    // The child advertises readiness after installing its message listener.
    // A network load event alone cannot establish that the editor is ready.
    window.addEventListener("message",offer);
    iframe.src=chrome.runtime.getURL("whiteboard.html")+"?lang="+events.language()+"#"+ticket;
    container.append(mirror,surface,iframe);
    const editor={
        iframe,surface,call,mode,reposition,
        get toolBounds(){return toolBounds;},
        get mirrorFailed(){return mirrorFailed;},
        mirror(value) {
            if(mirroring===value) return;
            if(!value && captured!==undefined) {
                port.postMessage({remotePointer:{type:"pointercancel",pointerId:captured}});
                if(surface.hasPointerCapture(captured)) surface.releasePointerCapture(captured);
                captured=undefined;
            }
            mirroring=value;
            if(!value) mirror.hidden=true;
            port.postMessage({mirrorInk:value});
        },
        remotePointer(event){port.postMessage({remotePointer:event});},
        forwardPointer:sendPointer,
        edgePointer(value){port.postMessage({edgePointer:value});},
        get page(){return page;},
        get selected(){return selected;},
        async load(key,prefs) {
            await connected;
            if(page===key) return;
            await call("lock",true);
            await journal.flush();
            const draft=await rpc("load",{page:key,mode});
            await call("restore",journal.scene(draft));
            page=key;
            await call("preferences",prefs||{});
            await call("lock",false);
            active=true;
        },
        async snapshot() {
            const value=await call(selected?"snapshotSelection":"snapshot");
            if(!value || value.empty) throw Error("请先书写或用套索选中需要的内容");
            return value;
        },
        show(visible,pass,focus=true) {
            iframe.hidden=!visible;
            if(!visible) {mirror.hidden=true;surface.hidden=true;}
            iframe.style.visibility=visible?"visible":"hidden";
            iframe.style.pointerEvents=pass?"none":"auto";
            if(visible) {reposition();if(!pass && focus) iframe.focus({preventScroll:true});}
        },
        export(){return {version:1,mode,objects:journal.objects()};},
        relocate:journal.relocate,
        dispose(){clearTimeout(timeout);window.removeEventListener("message",offer);port.close();iframe.remove();mirror.remove();surface.remove();},
    };
    return editor;
}
