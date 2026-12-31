import { locate, project } from "./anchors.js";

// This object is shared by the native site and extension hosts. Only their
// durable stores, UI announcements and window lifecycles differ.
export function inkJournal({layer, host, persist, message, missing, transform}) {
    let records=[], revision=0, scale=2, history=new Map(), last="", error;
    const nodes=new Map();
    let queue=Promise.resolve();
    function view(force=false) {
        if(!layer || !records.length) return;
        const positions=project(records,scale,nodes);
        const key=JSON.stringify(positions);
        if(!force && key===last) return;
        last=key;
        missing(positions.filter(([,pos])=>pos.hidden).length);
        transform(positions);
    }
    function change({keys,added,scale:unit}) {
        for(const row of added) {
            if(layer) {
                row.anchor=history.get(row.key)?.anchor || locate(row.bounds,unit,host);
                scale=unit;
            }
            history.set(row.key,row);
        }
        records=keys.map(key=>history.get(key));
        const snapshot=records;
        queue=queue.then(async()=>{
            if(error) return;
            revision=await persist({keys,added,expected:revision},snapshot);
        }).catch(reason=>{error=reason;message(reason.message);});
    }
    return {
        change,view,
        scale(value) {scale=value;},
        async flush() {await queue;if(error) throw error;},
        scene(draft) {
            if(draft && draft.version!==1) throw Error("请升级后再打开此原稿");
            revision=draft?.revision || 0;
            records=draft?.objects || [];
            history=new Map(records.map(row=>[row.key,row]));
            nodes.clear();last="";
            return {version:1,keys:records.map(row=>row.key),items:records.map(row=>row.item)};
        },
        objects:()=>records,
        relocate(){
            const positions=project(records,scale,nodes);
            const added=[];
            for(const [index,row] of records.entries()) {
                if(!positions[index][1].hidden) continue;
                const next={...row,anchor:{x:window.scrollX,y:window.scrollY,scale}};
                history.set(row.key,next);
                added.push(next);
            }
            if(added.length) change({keys:records.map(row=>row.key),added,scale});
            view();
        },
    };
}
