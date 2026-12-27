import {locate,project,wheel} from "./anchors";
export const rpc=async (action,message={})=>{
    const reply=await chrome.runtime.sendMessage({scope:"whiteboard",action,...message});
    if(!reply || reply.error) throw Error(reply?.error || "白板连接中断，请先导出原稿再刷新");
    return reply.result;
};
export function createEditor(mode,container,host,events) {
    const iframe = document.createElement("iframe");
    const ticket=crypto.randomUUID();
    const channel=new MessageChannel();
    const port=channel.port1;
    const pending=new Map();
    const cache=new Map();
    let id=0,scale=2,revision=0,page,queue=Promise.resolve(),failure,active=false,selected=false;
    let objects=[], archive=new Map();
    let ready,fail;
    const connected=new Promise((resolve,reject)=>{ready=resolve;fail=reject;});
    const timeout=setTimeout(()=>fail(Error("白板未能启动，请检查页面权限或更新扩展")),7000);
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
    function save({keys,added,scale:unit}) {
        if(!page || failure) return;
        for(const row of added) {
            if(mode==="page") {
                row.anchor=archive.get(row.key)?.anchor || locate(row.bounds,unit,host);
                scale=unit;
            }
            archive.set(row.key,row);
        }
        objects=keys.map(key=>archive.get(key));
        const current=page;
        queue=queue.then(async()=>{
            if(failure) return;
            revision=await rpc("save",{page:current,mode,patch:{keys,added,expected:revision}});
        }).catch(error=>{failure=error;events.message(error.message);});
    }
    let lastTransform="";
    function reposition() {
        if(mode!=="page" || !objects.length || !active || iframe.hidden) return;
        const view=project(objects,scale,cache);
        const key=JSON.stringify(view);
        if(key===lastTransform) return;
        lastTransform=key;
        const hidden=view.filter(([,pos])=>pos.hidden).length;
        events.missing(hidden);
        call("viewport",view).catch(error=>events.message(error.message));
    }
    port.onmessage=({data})=>{
        if(data.ready) {clearTimeout(timeout);ready();}
        if(data.id && pending.has(data.id)) {
            pending.get(data.id)(data);
            pending.delete(data.id);
        }
        if(data.change) save(data.change);
        if(data.preferences) events.preferences(data.preferences);
        if(data.selection) {selected=!!data.selection.count;events.selection(mode,selected);}
        if(data.wheel) wheel(data.wheel,host);
        if(data.pass!==undefined) events.pass(data.pass);
        if(data.escape) events.close();
        if(data.placed!==undefined) events.message(data.placed?"已复制，撤销只影响当前画布":"已取消放置");
    };
    iframe.title=mode==="page"?"全界面批注":"演算白板";
    iframe.className=mode;
    iframe.hidden=true;
    iframe.addEventListener("load",()=>{
        iframe.contentWindow.postMessage({type:"annotation-whiteboard:v1",ticket,watch:true,
            overlay:mode==="page",referenceViewportWidth:656},chrome.runtime.getURL("/"),[channel.port2]);
    },{once:true});
    iframe.src=chrome.runtime.getURL("whiteboard.html")+"#"+ticket;
    container.append(iframe);
    return {
        iframe,call,mode,reposition,
        get selected(){return selected;},
        async load(key,prefs) {
            await connected;
            if(page===key) return;
            await call("lock",true);
            await queue;
            if(failure) throw failure;
            const draft=await rpc("load",{page:key,mode});
            if(draft && draft.version!==1) throw Error("请升级后再打开此原稿");
            const rows=draft?.objects || [];
            await call("restore",{version:1,keys:rows.map(row=>row.key),items:rows.map(row=>row.item)});
            page=key;
            objects=rows;
            cache.clear();
            archive=new Map(objects.map(row=>[row.key,row]));
            revision=draft?.revision || 0;
            lastTransform="";
            await call("preferences",prefs||{});
            await call("lock",false);
            active=true;
        },
        async snapshot() {
            const value=await call(selected?"snapshotSelection":"snapshot");
            if(!value || value.empty) throw Error("请先书写或用套索选中需要的内容");
            return value;
        },
        show(visible,pass) {
            iframe.hidden=!visible;
            iframe.style.pointerEvents=pass?"none":"auto";
            if(visible) {reposition();if(!pass) iframe.focus({preventScroll:true});}
        },
        export(){return {version:1,mode,objects};},
        async relocate() {
            const view=project(objects,scale,cache);
            const next=objects.map((row,i)=>view[i][1].hidden?
                {...row,anchor:{x:window.scrollX,y:window.scrollY,scale}}:row);
            const added=next.filter((row,i)=>row!==objects[i]);
            for(const row of added) archive.set(row.key,row);
            save(next.length?{keys:next.map(row=>row.key),added,scale}:{keys:[],added:[],scale});
            reposition();
        },
        dispose(){clearTimeout(timeout);port.close();iframe.remove();},
    };
}
