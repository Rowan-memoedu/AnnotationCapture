import {graspRoot, openPageAnnotation} from "./grasp-annotation.js";
import {allWebOrigins, siteAdapter, siteMatches} from "./sites.mjs";
import {getShortcutMode} from "./shortcut-mode.mjs";
import {fingerprint,mergeDraft,record} from "./board-store.mjs";
import {current,settings,updatePreferences,authorize,signOut,recognize,requestPanel,diagnosticSettings,uploadDiagnostic} from "./board-account.mjs";
import {getPersonal,personalSettings,savePersonal} from "./board-provider-vault.mjs";
import {diagnosticOutbox} from "./diagnostic-outbox.mjs";

const diagnostics=diagnosticOutbox({identity:async()=>{
    const state=await diagnosticSettings();
    return {owner:state.account,auto:state.enabled,consent:state.consent};
},upload:uploadDiagnostic});

const hostFile = "host.js";
// After an update, existing Academy tabs have lost their isolated world.
// Reinstall the dock and its pen together without navigating the page.
export function restoreAcademyDock(tab) {
    if (!siteAdapter(tab?.url) || tab.id === undefined) return;
    const xp = chrome.runtime.getManifest().content_scripts.find(script =>
        script.js.includes("math-academy/daily-xp.js"));
    return chrome.scripting.executeScript({
        target: {tabId:tab.id}, files:[...xp.js,hostFile],
    });
}
function checkedTab(sender) {
    if (!sender.tab || !sender.documentId || sender.frameId!==0 || !/^https?:\/\//.test(sender.url))
        throw Error("请在普通网页中开启白板");
    return {tabId:sender.tab.id,documentIds:[sender.documentId]};
}
// Chrome's MessageSender URL may omit a trailing empty fragment even when
// the live tab and document URL retain it. Keep all meaningful fragments.
export function documentAddress(value) {
    return typeof value==="string" && value.endsWith("#") && new URL(value).hash===""
        ? value.slice(0,-1) : value;
}
async function foreground(sender) {
    const [tab,win]=await Promise.all([chrome.tabs.get(sender.tab.id),chrome.windows.getLastFocused()]);
    if(!tab.active || !win.focused || tab.windowId!==win.id || documentAddress(tab.url)!==documentAddress(sender.url))
        throw Error("请返回原标签页重新操作");
    return tab;
}
async function question(sender,identityOnly=false) {
    const site=siteAdapter(sender.url);
    if(!site) throw Error("当前网站仅支持白板");
    const [frame]=await chrome.scripting.executeScript({target:checkedTab(sender),world:"MAIN",
        injectImmediately:true,func:site.question,
        args:[null,[],false,{identityOnly,partial:true,dropdown:true,path:new URL(sender.url).pathname}]});
    if(frame?.documentId!==sender.documentId || !frame.result) throw Error("原题已关闭");
    if(!identityOnly && !frame.result.snapshot) throw Error(frame.result.error || "当前没有可填答的题目");
    return frame.result;
}
async function context(sender) {
    const site=siteAdapter(sender.url);
    const identity = site?await question(sender,true):{};
    if(identity.error) throw Error(identity.error);
    const {submitted,root,...stable}=identity;
    // An unresolved activity must not create a durable URL-only journal that
    // can be reopened on a different question after reloading the task.
    const transient = site && /^\/tasks\/\d+\//.test(new URL(sender.url).pathname) && !stable.step;
    if(transient) stable.document=sender.documentId;
    const account=await current();
    const key=id=>fingerprint([documentAddress(sender.url),stable,id,sender.tab.incognito]);
    const page=await key(account?.accountId);
    // Identify a late automatic link without exposing the account or weakening
    // the separate draft keys. A task change must still close the old board.
    const guestPage=account?.accountId && ["desktop","website"].includes(account.source)
        ? await key(undefined) : undefined;
    return {page,submitted,root,guestPage};
}
export async function configureHost(pattern,enabled) {
    if(!/^https?:\/\/[^/*?#@]+\/\*$/.test(pattern) || pattern.startsWith(new URL(graspRoot).origin+"/") || siteAdapter(pattern)) throw Error("不支持此站点");
    const id="ink-"+(await fingerprint(pattern)).slice(0,24);
    const existing=await chrome.scripting.getRegisteredContentScripts({ids:[id]});
    if(!enabled) {
        if(existing.length) await chrome.scripting.unregisterContentScripts({ids:[id]});
        if(pattern!=="https://124.221.144.155/*") await chrome.permissions.remove({origins:[pattern]});
        for(const tab of await chrome.tabs.query({url:pattern})) {
            await chrome.tabs.sendMessage(tab.id,{board:"dispose"},{frameId:0}).catch(()=>{});
        }
    } else if(!existing.length) {
        if(!await chrome.permissions.contains({origins:[pattern]})) throw Error("尚未获得此站点的权限");
        await chrome.scripting.registerContentScripts([{id,matches:[pattern],js:[hostFile],runAt:"document_idle",persistAcrossSessions:true}]);
    }
}
const allSitesId="ink-all-sites";
const shortcutFile="page-shortcut.js";
async function installGlobalShortcut() {
    const tabs=await chrome.tabs.query({url:allWebOrigins});
    await Promise.allSettled(tabs.filter(tab=>tab.url && !tab.url.startsWith(graspRoot) && !siteAdapter(tab.url))
        .map(tab=>chrome.scripting.executeScript({target:{tabId:tab.id},files:[shortcutFile]})));
}
export async function configureAllHosts(enabled) {
    const registered=await chrome.scripting.getRegisteredContentScripts();
    const exists=registered.some(row=>row.id===allSitesId);
    if(enabled) {
        if(!await chrome.permissions.contains({origins:allWebOrigins})) throw Error("尚未获得普通网页的访问权限");
        if(!exists) await chrome.scripting.registerContentScripts([{
            id:allSitesId,matches:allWebOrigins,excludeMatches:[...siteMatches,graspRoot+"*"],
            js:[shortcutFile],runAt:"document_idle",persistAcrossSessions:true,
        }]);
        await installGlobalShortcut();
    } else {
        if(exists) await chrome.scripting.unregisterContentScripts({ids:[allSitesId]});
        const pinned=registered.filter(row=>row.id.startsWith("ink-") && row.id!==allSitesId).flatMap(row=>row.matches);
        const retained=new Set((await chrome.tabs.query({url:[...siteMatches,graspRoot+"*",...pinned]})).map(tab=>tab.id));
        for(const tab of await chrome.tabs.query({url:allWebOrigins})) {
            await chrome.tabs.sendMessage(tab.id,{board:"disable-global"},{frameId:0}).catch(()=>{});
            if(!retained.has(tab.id)) await chrome.tabs.sendMessage(tab.id,{board:"dispose"},{frameId:0}).catch(()=>{});
        }
        await chrome.permissions.remove({origins:allWebOrigins});
    }
}
// This runs in the top frame's isolated world, after injection. Native
// requests expire even if injection or extension startup was delayed.
export async function activateBoard(mode,url,until) {
    const host=await globalThis[Symbol.for("annotation.whiteboard.host")];
    const address=value=>value.endsWith("#") && new URL(value).hash===""?value.slice(0,-1):value;
    if(!host || address(location.href)!==address(url)) return false;
    if(until!==null) {
        if(!Number.isFinite(until) || Date.now()>=until || document.hidden) return false;
        if(host.shortcut?.(mode)) return true;
        if(!document.hasFocus()) return false;
        // Acknowledge dispatch, not completion: first-use language selection
        // and draft restoration must not trigger a second desktop capture.
        host.open(mode).catch(host.report);
        return true;
    }
    await host.open(mode);
    return true;
}
async function activeShortcut(tab,mode,until,documentId) {
    if(!Number.isFinite(until) || Date.now()>=until) return false;
    try {
        return await chrome.tabs.sendMessage(tab.id,{board:"shortcut",mode,until},
            documentId?{documentId}:{frameId:0})===true;
    } catch {return false;}
}
export async function openBoard(tab,mode,until,documentId,preferActive=false) {
    if (tab?.id===undefined || !tab.url || (until!==undefined && Date.now()>=until)) return false;
    try {
        if(tab.url?.startsWith(graspRoot)) {
            const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:openPageAnnotation,args:[graspRoot,until??Date.now()+3000]});
            if(!frame.result) throw Error("请在网站的学习页面使用内置白板");
        } else {
            if (!/^https?:\/\//.test(tab.url)) throw Error("此页面受浏览器保护，请打开普通网页");
            // An active board can acknowledge the native shortcut without
            // reinjecting the host or waiting for editor/draft restoration.
            if((until!==undefined || preferActive) && await activeShortcut(tab,mode,until??Date.now()+1500,documentId)) return true;
            if(until!==undefined && Date.now()>=until) return false;
            const target=documentId ? {tabId:tab.id,documentIds:[documentId]} : {tabId:tab.id};
            const [injected]=await chrome.scripting.executeScript({target,files:[hostFile]});
            const [frame]=await chrome.scripting.executeScript({
                target:injected?.documentId ? {tabId:tab.id,documentIds:[injected.documentId]} : {tabId:tab.id},
                func:activateBoard,args:[mode,tab.url,until??null],
            });
            if(!frame?.result) return false;
        }
        void chrome.action?.setBadgeText({tabId:tab.id,text:""}).catch(()=>{});
        return true;
    } catch (error) {
        if(until===undefined) {
            await chrome.action.setBadgeText({tabId:tab.id,text:"!"}).catch(()=>{});
            await chrome.action.setTitle({tabId:tab.id,title:"白板未打开 · "+error.message}).catch(()=>{});
        }
        return false;
    }
}
const active=new Map();
let websiteRecognition=false;
export function installWhiteboard(writeQuestion,nativePort,personalRecognize,encryptDiagnostic) {
    chrome.alarms.create("recognition-diagnostic-upload", {periodInMinutes:1});
    chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==="recognition-diagnostic-upload") void diagnostics.drain();});
    void diagnostics.drain();
    chrome.runtime.onMessageExternal.addListener((message,sender,respond)=>{
        if(sender.frameId!==0 || !sender.url?.startsWith(graspRoot) || sender.tab?.incognito ||
           message?.board!==1) return;
        (async()=>{
            if(message.personalRecognition) {
                const config=await getPersonal(true);
                if(!config) return {personal:false};
                await foreground(sender);
                if(websiteRecognition) return {personal:true,error:"Recognition is already running."};
                websiteRecognition=true;
                try {
                    const body=message.personalRecognition;
                    const data=await personalRecognize(config,"recognize",body);
                    return {personal:true,data};
                } catch(error) {return {personal:true,error:error.message};}
                finally {websiteRecognition=false;}
            }
            const session=await current();
            const {linkUntil}=await chrome.storage.session.get("linkUntil");
            const explicit=linkUntil>Date.now() && new URL(sender.url).searchParams.get("whiteboard")==="connect";
            if(message.probe) return {connect:explicit || !session?.blocked && !session?.token};
            if(!/^[a-zA-Z0-9_-]{43}$/.test(message.grant)) return {linked:false};
            if(explicit) await chrome.storage.session.remove("linkUntil");
            if(!explicit && (session?.token || session?.blocked)) return {linked:false};
            return {linked:!!(await authorize({grant:message.grant,source:"website"},explicit)).account};
        })().then(respond,()=>respond(message.personalRecognition?
            {personal:true,error:"Personal API is unavailable. Check extension settings."}:{linked:false}));
        return true;
    });
    chrome.action.onClicked.addListener(tab=>openBoard(tab,"paper"));
    chrome.commands.onCommand.addListener(async(name,tab)=>{
        if(name!=="annotate-page" && name!=="annotate-alternate") return;
        const target=tab || (await chrome.tabs.query({active:true,lastFocusedWindow:true}))[0];
        await openBoard(target,name==="annotate-page"?await getShortcutMode():"page",undefined,undefined,name==="annotate-page");
    });
    chrome.runtime.onInstalled.addListener(async()=>{
        const registered=await chrome.scripting.getRegisteredContentScripts();
        const matches=[...siteMatches,...registered.filter(row=>row.id.startsWith("ink-") && row.id!==allSitesId).flatMap(row=>row.matches)];
        for(const tab of await chrome.tabs.query({url:matches}))
            if(!tab.url?.startsWith(graspRoot)) chrome.scripting.executeScript({target:{tabId:tab.id},files:[hostFile]}).catch(()=>{});
        if(registered.some(row=>row.id===allSitesId)) await installGlobalShortcut();
    });
    chrome.tabs.onActivated.addListener(({windowId})=>{for(const [doc,item] of active) if(item.window===windowId) active.delete(doc);});
    chrome.tabs.onRemoved.addListener(id=>{
        for(const [doc,item] of active) if(item.tab===id) active.delete(doc);
        void chrome.storage.session.remove("academy-board-mode-"+id).catch(()=>{});
    });
    chrome.tabs.onUpdated.addListener((id,change)=>{if(change.url || change.status==="loading")
        for(const [doc,item] of active) if(item.tab===id) active.delete(doc);});
    async function handle(msg,sender) {
        const options=sender.url?.split("?")[0]===chrome.runtime.getURL("options.html");
        if(options) {
            if(msg.action==="diagnostic-status") return diagnosticSettings();
            if(msg.action==="diagnostic-setting" && typeof msg.enabled==="boolean") {
                const state=await diagnosticSettings(msg.enabled);
                void diagnostics.drain();
                return state;
            }
            if(msg.action==="desktop" && nativePort()) return requestPanel();
            if(msg.action==="login") return authorize({inviteCode:msg.code,source:"invite"},true);
            if(msg.action==="logout") return signOut();
            if(msg.action==="host") return configureHost(msg.pattern,msg.enabled);
            if(msg.action==="all-hosts") return configureAllHosts(msg.enabled===true);
            if(msg.action==="status") return {...await updatePreferences(),desktop:!!nativePort()};
            if(msg.action==="preferences") return updatePreferences(msg.patch);
            if(msg.action==="personal-status") return personalSettings();
            if(msg.action==="personal-save") return savePersonal(msg.config);
            if(msg.action==="personal-test") {
                const config=await getPersonal();
                if(!config) throw Error("Select Personal API and save it first.");
                return personalRecognize(config,"recognize",{png:msg.png,outputFormat:"latex",multipleFormulas:true});
            }
            throw Error("不支持的设置操作");
        }
        checkedTab(sender);
        if(msg.action==="diagnostic-status") {
            const state=await diagnosticSettings();
            return {...state,enabled:state.enabled && !sender.tab.incognito};
        }
        if(msg.action==="diagnostic-upload") {
            if(msg.automatic && sender.tab.incognito) throw Error("无痕窗口不自动上传");
            return uploadDiagnostic(msg);
        }
        if(msg.action==="diagnostic-encrypt") {
            return encryptDiagnostic(msg.record);
        }
        if(msg.action==="diagnostic-queue") {
            if(sender.tab.incognito || msg.automatic!==true || typeof msg.envelope!=="string" || msg.envelope.length>24*1024*1024 ||
                !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(msg.id)) throw Error("无效的识别日志");
            const {id,envelope,owner,consent}=msg;
            return diagnostics.enqueue({id,envelope,owner,consent,automatic:true});
        }
        if(msg.action==="academy-board-mode" && siteAdapter(sender.url)) {
            const key="academy-board-mode-"+sender.tab.id;
            if(!Object.hasOwn(msg,"mode")) return (await chrome.storage.session.get(key))[key];
            if(msg.mode===null) await chrome.storage.session.remove(key);
            else if(["page","paper"].includes(msg.mode)) await chrome.storage.session.set({[key]:msg.mode});
            else throw Error("白板模式无效");
            return true;
        }
        if(msg.action==="shortcut") {
            const tab=await foreground(sender);
            if(!Number.isFinite(msg.until) || msg.until>Date.now()+1500) return false;
            return openBoard(tab,await getShortcutMode(),msg.until,sender.documentId);
        }
        if(msg.action==="options"){
            const pattern=new URL(sender.url).origin+"/*";
            const params=siteAdapter(sender.url)?"":"?site="+encodeURIComponent(pattern);
            await chrome.tabs.create({url:chrome.runtime.getURL("options.html")+params});
            return;
        }
        if(msg.action==="status") return settings();
        if(msg.action==="preferences") return updatePreferences(msg.patch);
        if(msg.action==="context") return context(sender);
        if(msg.action==="targets") return (await question(sender)).snapshot.context.fields.length;
        if(msg.action==="load" || msg.action==="save") {
            if(!/^[a-f0-9]{64}$/.test(msg.page) || !["page","paper"].includes(msg.mode)) throw Error("白板身份无效");
            const key=msg.page+"."+msg.mode;
            if(sender.tab.incognito) throw Error("无痕窗口不保存白板，请使用普通窗口");
            if(msg.action==="load") return record("pages",key);
            const draft=await record("pages",key,old=>mergeDraft(old,msg.patch));
            return draft.revision;
        }
        const tab=await foreground(sender);
        const doc=sender.documentId;
        const site=siteAdapter(sender.url);
        const account=await current();
        if(msg.action==="capture"){
            const png=await chrome.tabs.captureVisibleTab(tab.windowId,{format:"png"});
            await foreground(sender);
            return png;
        }
        if(msg.action==="statement-layout") {
            if(!site || (await context(sender)).page!==msg.page) return null;
            const original=await question(sender).catch(()=>null);
            return original?.statementLayout?{layout:original.statementLayout,identity:await fingerprint(original.snapshot)}:null;
        }
        if(msg.action==="begin") {
            if((await context(sender)).page!==msg.page) throw Error("页面已变化，请重新识别");
            if(msg.previousTicket!==undefined && active.get(doc)?.ticket!==msg.previousTicket)
                throw Error("识别结果已过期，请重新识别");
            const ticket=crypto.randomUUID();
            const slot={ticket,page:msg.page,tab:tab.id,window:tab.windowId,account:account?.accountId};
            active.set(doc,slot);
            if(msg.fill) {
                const {snapshot,fieldBoxes}=await question(sender);
                slot.snapshot=snapshot;
                return {ticket,context:snapshot.context,fieldBoxes,identity:await fingerprint(snapshot)};
            }
            if(site && msg.offerFill) {
                const original=await question(sender).catch(()=>null);
                if(original?.snapshot) {
                    const {snapshot,fieldBoxes,statementLayout}=original;
                    const {context}=snapshot;
                    const choiceMapped=!!msg.mapChoice && context.fields.length===1 && context.fields[0].format==="choice";
                    const mapped=choiceMapped || !!msg.mapFields && (context.fields.length>1 || context.fields[0]?.format==="dropdown");
                    if(mapped) slot.snapshot=snapshot;
                    return {ticket,context,fieldBoxes,statementLayout,mapped,choiceMapped,identity:await fingerprint(snapshot)};
                }
            }
            return {ticket};
        }
        if(msg.action==="receipt") return record("receipts",msg.ticket);
        const op=active.get(doc);
        if(!op || op.ticket!==msg.ticket || op.account!==account?.accountId || op.page!==(await context(sender)).page || active.get(doc)!==op)
            throw Error("题目、标签页或白板账号已经变化，请重新识别");
        if(msg.action==="read") {
            const {png,options}=msg;
            const body={png,...options,operationId:msg.ticket};
            const fields=!!op.snapshot;
            if(fields) {
                const {targetIds,layout}=options;
                body.context={...op.snapshot.context,...(targetIds?{targetIds}:{})};
                // Keep the original snapshot unchanged for write-time validation.
                // The layout suffix is also needed for ink written on blank paper.
                if(layout) {
                    if(typeof layout!=="string" || !layout.startsWith("\nVisible empty control centers ") ||
                       body.context.question.length+layout.length>16000) throw Error("答题框位置无效");
                    body.context.question+=layout;
                }
                delete body.layout;
                delete body.targetIds;
            }
            const data=await recognize(fields?"answer-fields":"recognize",body,op.account,personalRecognize);
            if(active.get(doc)!==op) throw Error("已切换标签页，识别结果已过期");
            return data;
        }
        if(msg.action==="write" && site && op.snapshot) {
            if(op.writing) throw Error("正在回读，请勿重复提交");
            op.writing=true;
            try {
                const fresh=await question(sender);
                if(JSON.stringify(op.snapshot)!==JSON.stringify(fresh.snapshot)) throw Error("题目或原有答案已更改，请重新识别");
                const bound={tabId:tab.id,documentId:doc,snapshot:op.snapshot,partial:true,dropdown:true,path:new URL(tab.url).pathname};
                await foreground(sender);
                if(active.get(doc)!==op) throw Error("原题已切换");
                const result=await writeQuestion(bound,site,{answers:msg.answers,detailed:true,overwriteIds:msg.overwriteIds,until:Date.now()+5000});
                if(result.filled) {
                    active.delete(doc);
                    // Advance only through the values that the field adapter
                    // verified. A later DOM snapshot could include a manual edit.
                    const confirmed=new Map(result.readback.map(({id,value})=>[id,value]));
                    const next=structuredClone(op.snapshot);
                    for(const field of next.context.fields)
                        if(confirmed.has(field.id)) field.current=confirmed.get(field.id);
                    const nextIdentity=await fingerprint(next);
                    result.nextIdentity=nextIdentity;
                    await record("receipts",op.ticket,()=>({filled:result.filled,nextIdentity,at:Date.now()}));
                }
                return result;
            } finally {op.writing=false;}
        }
        throw Error("当前操作不可用");
    }
    chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
        if(msg?.scope!=="whiteboard" || sender.id!==chrome.runtime.id) return;
        handle(msg,sender).then(result=>reply({result}),error=>reply({error:String(error.message).slice(0,400)}));
        return true;
    });
}
