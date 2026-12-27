// Service worker only. No content script gets a handle to this database.
let opening;
function database() {
    if (!opening) opening = new Promise((resolve,reject)=>{
        const request = indexedDB.open("annotation-whiteboard",1);
        request.onupgradeneeded = () => {
            for (const name of ["pages","accounts","receipts"]) request.result.createObjectStore(name);
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
    }).catch(error=>{opening=undefined;throw error;});
    return opening;
}
export async function record(store,key,update) {
    const db = await database();
    return new Promise((resolve,reject)=>{
        const tx = db.transaction(store,update?"readwrite":"readonly");
        const objects = tx.objectStore(store);
        const read = objects.get(key);
        let result;
        tx.oncomplete = ()=>resolve(result);
        tx.onabort = ()=>reject(tx.error || Error("存储空间不足，原稿仍保留在画布中"));
        read.onsuccess = ()=>{
            try {
                result=read.result;
                if(update) {
                    result=update(result);
                    if(result===undefined) objects.delete(key);
                    else objects.put(result,key);
                }
            } catch (error) {reject(error);tx.abort();}
        };
    });
}
export function mergeDraft(before,patch) {
    if (before && before.version !== 1) throw Error("无法编辑新版原稿，请先更新扩展");
    if ((before?.revision ?? 0)!==patch.expected) throw Error("另一标签页修改了这份白板，请先导出本页笔迹");
    const {keys,added}=patch;
    if(!Array.isArray(keys) || keys.length>1000 || new Set(keys).size!==keys.length) throw Error("笔迹数量已达上限");
    const entries = new Map((before?.objects || []).map(row=>[row.key,row]));
    for(const row of added) entries.set(row.key,row);
    const objects = keys.map(key=>entries.get(key));
    if(objects.some(item=>!item)) throw Error("笔迹版本不一致，请导出当前原稿");
    return {version:1, revision:patch.expected+1, objects, saved:Date.now()};
}
export async function fingerprint(value) {
    const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
}
