// Both hosts persist only encrypted, explicitly authorized automatic records.
let opening;
function database() {
    if (!opening) opening = new Promise((resolve,reject) => {
        const request = indexedDB.open("annotation-recognition-outbox", 1);
        request.onupgradeneeded = () => {
            const store = request.result.createObjectStore("records", {keyPath:"id"});
            store.createIndex("owner", "owner");
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    }).catch(error=>{opening=undefined;throw error;});
    return opening;
}

async function operation(mode, run) {
    const db = await database();
    return new Promise((resolve,reject) => {
        const transaction = db.transaction("records", mode);
        const request = run(transaction.objectStore("records"));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error);
    });
}

export function diagnosticOutbox({identity, upload}) {
    let draining;
    async function flush() {
        const current = await identity();
        if (!current.owner) return;
        const records = await operation("readonly", store => store.index("owner").getAll(current.owner));
        for (const record of records.sort((a,b)=>a.at-b.at)) {
            const state = await identity();
            if (state.owner !== current.owner) return;
            if (!state.auto || !record.consent || record.consent!==state.consent || record.at < Date.now()-30*86400000) {
                await operation("readwrite", store => store.delete(record.id));
                continue;
            }
            const receipt = await upload(record);
            if (receipt?.id !== record.id) throw Error("Diagnostic receipt mismatch");
            await operation("readwrite", store=>store.delete(record.id));
        }
    }
    const drain = () => draining ??= flush().catch(()=>{}).finally(()=>{draining=undefined;});
    return {drain, async enqueue(record) {
        const state=await identity();
        if (!state.auto || state.owner!==record.owner || !record.consent || record.consent!==state.consent) return false;
        await operation("readwrite", store => store.put({...record,at:Date.now()}));
        void drain();
        return true;
    }};
}
