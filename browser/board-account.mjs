import { record } from "./board-store.mjs";

const root = "https://124.221.144.155/annotationcapture/api/";
export const current = () => record("accounts", "current");
async function gateway(path, body, token) {
    const response = await fetch(root + path, {
        method: body ? "POST" : "GET", credentials: "omit", cache:"no-store", redirect:"error",
        headers: {"Content-Type":"application/json", ...(token ? {Authorization:"Bearer " + token} : {})},
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(28000),
    });
    const data = await response.json().catch(()=>({}));
    if (!response.ok) {
        if (response.status === 401) throw Error("授权无效，请在扩展设置中重新登录");
        if (response.status === 429) throw Error(data.error==="daily_limit"?"今日识别额度已用完":"识别繁忙，请稍后重试");
        throw Error(response.status===400 ? "无法辨认，请缩小选区或调整原稿" : "识别服务暂不可用，请保留原稿");
    }
    return data;
}
export async function recognize(path,body,accountId) {
    const session = await current();
    if (!session?.token || session.accountId!==accountId) throw Error("请在扩展设置中登录后再识别");
    const data=await gateway(path,body,session.token);
    if ((await current())?.token!==session.token) throw Error("登录状态已改变，请重新识别");
    return data;
}
const prefsKey = session => "preferences."+(session?.accountId || "local");
export async function settings() {
    const session = await current();
    const {preferences,dirty} = await record("accounts",prefsKey(session)) || {};
    return {account: session?.accountId, label:session?.label, source:session?.source, preferences, pending:!!Object.keys(dirty||{}).length};
}
export async function updatePreferences(patch={}) {
    const session = await current();
    const key = prefsKey(session);
    const pending = await record("accounts",key,old=>({
        preferences:{...old?.preferences,...patch},dirty:{...old?.dirty,...patch},revision:old?.revision??0,
    }));
    if(session?.token) {
        const synced = await gateway("whiteboard/settings",{
            changes:pending.dirty, revision:pending.revision,
        },session.token).catch(()=>null);
        if(synced?.preferences) await record("accounts",key,local=>{
            if (local.revision>synced.revision) return local;
            const dirty = Object.fromEntries(Object.entries(local.dirty).filter(([name,value])=>
                JSON.stringify(pending.dirty[name])!==JSON.stringify(value)));
            return {revision:synced.revision,preferences:{...synced.preferences,...dirty},dirty};
        });
    }
    return settings();
}
export async function authorize({inviteCode,grant,source},explicit=false) {
    const existing = await current();
    if (!explicit && existing?.blocked) return settings();
    const data = await gateway(grant?"whiteboard/claim":"login",grant?{grant}:{inviteCode});
    if(!data.accountId || !data.token) throw Error("白板授权不可用");
    const next = {accountId:data.accountId,label:data.label,token:data.token,source};
    if (!explicit && existing?.token && existing.accountId!==next.accountId) {
        await gateway("whiteboard/logout",{},next.token).catch(()=>{});
        throw Error("此浏览器已有另一白板账号，请在设置中切换");
    }
    await record("accounts","current",old=>{
        if (existing?.token!==old?.token || old?.blocked!==existing?.blocked) throw Error("账号已切换，请重试");
        return next;
    });
    if(existing?.token) await gateway("whiteboard/logout",{},existing.token).catch(()=>{});
    return updatePreferences();
}
export async function signOut() {
    const session=await current();
    await record("accounts","current",()=>({blocked:true}));
    if(session?.token) await gateway("whiteboard/logout",{},session.token);
    return settings();
}
export async function grantForPeer(accountId) {
    const session=await current();
    if(!session?.token || session.accountId!==accountId) return;
    return (await gateway("whiteboard/grant",{},session.token)).grant;
}
