// Only the extension service worker opens this vault. CryptoKey is non-extractable
// and stored by the browser via IndexedDB structured clone.
import {record} from "./board-store.mjs";

const slot = "personal-provider";
const encode = new TextEncoder();
const decode = new TextDecoder();
export const providers = {
    deepseek: {url:"https://api.deepseek.com/v1", model:"deepseek-flash"},
    openai: {url:"https://api.openai.com/v1", model:"gpt-4.1-mini"},
    google: {url:"https://generativelanguage.googleapis.com/v1beta", model:"gemini-2.5-flash"},
    anthropic: {url:"https://api.anthropic.com/v1", model:"claude-sonnet-4-6"},
    compatible: {url:"", model:""},
};
export function validateEndpoint(value) {
    const url = new URL(value);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" &&
        ["localhost","127.0.0.1","[::1]"].includes(url.hostname))) ||
        url.username || url.password || url.search || url.hash)
        throw Error("Use an HTTPS API endpoint or a local loopback endpoint.");
    return url.href.replace(/\/$/,"");
}
export function apiHostPermission(endpoint) {
    const url = new URL(endpoint);
    return url.protocol+"//"+url.hostname+"/*";
}
async function vault() {
    return await record("accounts",slot) || {mode:"shared",website:true,profiles:{}};
}
export async function personalSettings() {
    const {mode,website,active,profiles} = await vault();
    return {mode,website,active,profiles:Object.fromEntries(Object.entries(profiles).map(
        ([id,{endpoint,model}])=>[id,{endpoint,model,hasKey:true}]))};
}
export async function savePersonal(input) {
    const {mode,website,provider,model,apiKey,remove} = input;
    if (!["shared","personal"].includes(mode) || typeof website!=="boolean" ||
        !Object.hasOwn(providers,provider)) throw Error("Invalid recognition settings.");
    const previous = await vault();
    // Switching back to the account service does not require a personal profile.
    if(mode==="shared" && !remove) {
        await record("accounts",slot,old=>({...old,profiles:old?.profiles||{},mode,website,revision:crypto.randomUUID()}));
        return personalSettings();
    }
    const endpoint = validateEndpoint(input.endpoint || providers[provider].url);
    const key = previous.key || await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
    let profile = previous.profiles[provider];
    if (remove) profile = undefined;
    else if (typeof apiKey==="string" && apiKey.trim()) {
        if (apiKey.length>4096) throw Error("Invalid API key.");
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const cipher = await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:encode.encode(provider)},key,encode.encode(apiKey.trim()));
        profile = {iv,cipher,endpoint,model};
    } else if (profile) {
        // A saved secret must never be sent to a changed origin without supplying it again.
        if (new URL(profile.endpoint).origin!==new URL(endpoint).origin)
            throw Error("Enter the API key again when changing the origin.");
        profile = {...profile,endpoint,model};
    }
    if (profile && (typeof model!=="string" || !model.trim() || model.length>200))
        throw Error("Enter a valid model.");
    if (mode==="personal" && !profile) throw Error("Save an API key first.");
    if (profile && !await chrome.permissions.contains({origins:[apiHostPermission(endpoint)]}))
        throw Error("Grant the API host permission first.");
    await record("accounts",slot,old=>{
        if (old?.revision!==previous.revision) throw Error("Settings changed. Reload and retry.");
        const profiles = {...previous.profiles};
        if (profile) profiles[provider]=profile; else delete profiles[provider];
        return {key,profiles,mode,website,active:provider,revision:crypto.randomUUID()};
    });
    return personalSettings();
}
export async function getPersonal(website=false) {
    const config=await vault();
    if(config.mode!=="personal" || website && !config.website) return null;
    const profile=config.profiles[config.active];
    if(!profile || !await chrome.permissions.contains({origins:[apiHostPermission(profile.endpoint)]}))
        throw Error("Personal API needs configuration or host permission.");
    const apiKey=decode.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:profile.iv,
        additionalData:encode.encode(config.active)},config.key,profile.cipher));
    return {provider:config.active,endpoint:profile.endpoint,model:profile.model,apiKey};
}
