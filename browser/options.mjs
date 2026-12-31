import {interfaceLabels,validLanguage} from "./board-language.mjs";
import {personalOptions} from "./personal-options.js";
import {allWebOrigins} from "./sites.mjs";
import {getShortcutMode,normalizeShortcutMode} from "./shortcut-mode.mjs";
const language=document.getElementById("language");
const initial=(await chrome.storage.local.get("whiteboardLanguage")).whiteboardLanguage;
const english=initial==="en";
const labels=interfaceLabels({
    "扩展已更新，请重新加载扩展后打开设置": "The extension was updated. Reload it and open Settings again.",
    "未获得权限，仍可通过扩展按钮临时使用": "Permission denied. You can still use the extension button on this tab.",
    "已记住，下次访问时显示入口": "Pinned. The launcher will appear on your next visit.",
    "已取消常驻": "Unpinned",
    "笔色": "Ink color",
    "笔宽": "Stroke width",
    "数位笔压感": "Pen pressure",
    "压感灵敏度": "Pressure sensitivity",
    "涂抹删除": "Scribble to erase",
    "停笔成形": "Hold to snap shapes",
    "套索范围": "Lasso rule",
    "相交": "Intersects",
    "完全包含": "Fully enclosed",
    "符号计算": "Symbolic calculation",
    "小数位数": "Decimal places",
    "计算填答使用小数": "Use decimals when filling calculated answers",
    "填写时允许替换已有答案": "Allow replacing existing answers",
    "公式字体": "Formula font",
    "默认识别格式": "Default recognition format",
    "行内公式": "Inline math",
    "Markdown 公式": "Markdown math",
    "计算器": "Calculator",
    "小数": "Decimal",
    "自动": "Automatic",
    "纯文本": "Plain text",
    "图文识别服务": "Recognition provider",
    "未登录 · 可离线书写和计算": "Signed out · writing and calculation work offline",
    " · 偏好待同步": " · Preferences pending",
    "已保存在本机": "Saved on this device",
    "已保存在本机，等待同步": "Saved on this device. Sync pending.",
    "偏好已同步": "Preferences synced",
    "正在登录…": "Signing in…",
    "已登录": "Signed in",
    "无法读取批注邀请码文件": "Cannot read this invitation file",
    "已退出，暂停自动登录": "Signed out. Automatic sign-in paused.",
    "已连接桌面端 ": "Desktop connected ",
    " · 快捷键、启动、诊断和归档目录仅保存在本机": " · Shortcuts, startup, diagnostics and archives stay on this device",
    "下次桌面连接时将打开设置，最长约 30 秒": "Settings will open at the next desktop connection, within 30 seconds.",
    "请重新加载扩展以启用快捷键": "Reload the extension to enable keyboard shortcuts",
    "Alt+W 默认打开": "Alt+W opens by default",
    "全界面批注允许点击网页控件": "Allow page controls during full-page annotation",
    "开启后可点击选项、下拉框、按钮、导航和复习卡片。关闭后可用鼠标在这些位置书写。": "Click choices, dropdowns, buttons, navigation and review cards. Turn off to draw over them with the mouse.",
    "适用网站": "Website",
    "全界面批注": "Full-page annotation",
    "侧边白板": "Side whiteboard",
    "批注快捷键 · ": "Annotation shortcut · ",
    "请在浏览器的扩展快捷键设置中将默认批注设为 Alt+W。": "Set the default annotation command to Alt+W in the browser's extension shortcut settings.",
    "网站批注": "Website annotation",
    "在所有普通网页启用白板": "Enable whiteboards on all regular web pages",
    "一次授权即可在新网站使用侧边白板，并让桌面 Alt+W 优先调用网页批注。": "Grant access once to use the side whiteboard on new sites and prioritize page annotation from the desktop Alt+W shortcut.",
    "无法读取设置，请刷新后重试。": "Could not read settings. Reload and try again.",
    "保存中…": "Saving…",
    "专注模式已开启。": "Focus mode enabled.",
    "专注模式已关闭。": "Focus mode disabled.",
    "无法保存设置，请重试。": "Could not save settings. Try again.",
    "批注邀请码": "Invitation code",
    "专注模式": "Focus mode",
    "白板与网页填答设置": "Whiteboard settings",
    "白板与网页填答": "Whiteboard and web answers",
    "当前网站": "Current site",
    "记住此网站": "Pin on this site",
    "取消常驻": "Unpin",
    "白板账号": "Whiteboard account",
    "用 GraspMemoEdu 登录": "Sign in with GraspMemoEdu",
    "登录": "Sign in",
    "退出": "Sign out",
    "从本机邀请码文件登录": "Use a local invitation file",
    "书写和识别": "Drawing and recognition",
    "笔迹仅保存在当前浏览器。识别只发送所选内容和填答所需的题面。扩展不会触发网站判题。": "Ink stays in this browser. Recognition sends only the selection and required question context. The extension never grades an answer.",
    "打开此设备的桌面设置": "Open desktop settings",
    "未连接桌面程序。快捷键、启动、诊断和归档目录仅在本机设置。": "Desktop disconnected. Shortcuts, startup, diagnostics and archives are managed on this device.",
    "完成 Topic 后跳过结算页，自动进入下一项，在右侧短暂显示本次 XP 变化。": "After a Topic, skip the summary, open the next task and briefly show the XP change on the right.",
    "识别后自动退出": "Exit after recognition",
    "界面语言": "Interface language"
});
const tr=value=>labels.text(value,english);
language.value=validLanguage(initial)?initial:"";
language.onchange=async()=>{
    if(!validLanguage(language.value)) return;
    await chrome.storage.local.set({whiteboardLanguage:language.value});
    location.reload();
};
language.options[0].disabled=true;
document.documentElement.lang=english?"en":"zh-CN";
document.title=tr(document.title);
labels.apply(document,english);
for(const element of document.querySelectorAll("p:not(:has(*)),#focus-description,#all-sites-description,#page-click-description"))
    element.textContent=tr(element.textContent);
const toggle = document.getElementById("focus-mode");
const status = document.getElementById("save-status");
const elem=id=>document.getElementById(id);
async function request(action,props={}) {
    const reply=await chrome.runtime.sendMessage({scope:"whiteboard",action,...props});
    if(reply?.error) throw Error(reply.error);
    if(!reply || (action==="status" && !reply.result)) throw Error("扩展已更新，请重新加载扩展后打开设置");
    return reply.result;
}
const info=message=>{elem("notice").textContent=tr(message);};
const showError=error=>info(error.message);
elem("version").textContent="v"+chrome.runtime.getManifest().version;
const website=document.querySelector('a[href*="whiteboard=connect"]');
website.onclick=async event=>{
    event.preventDefault();
    await chrome.storage.session.set({linkUntil:Date.now()+300000});
    await chrome.tabs.create({url:website.href});
};
const site=new URL(location.href).searchParams.get("site");
const allSites=elem("all-sites");
async function refreshAllSites() {
    allSites.checked=await chrome.permissions.contains({origins:allWebOrigins}) &&
        (await chrome.scripting.getRegisteredContentScripts({ids:["ink-all-sites"]})).length>0;
    allSites.disabled=false;
}
allSites.onchange=async()=>{
    const enabled=allSites.checked;
    allSites.disabled=true;
    try {
        if(enabled && !await chrome.permissions.request({origins:allWebOrigins})) return;
        await request("all-hosts",{enabled});
        elem("all-sites-status").textContent="";
    } catch(error) {elem("all-sites-status").textContent=tr(error.message);}
    finally {await refreshAllSites();}
};
void refreshAllSites().catch(showError);
if(site && /^https?:\/\/[^/*?#@]+\/\*$/.test(site)) {
    elem("site").hidden=false;
    elem("origin").textContent=site.slice(0,-2);
    elem("remember").onclick=async()=>{
        try {
            if(!await chrome.permissions.request({origins:[site]})) return info("未获得权限，仍可通过扩展按钮临时使用");
            await request("host",{pattern:site,enabled:true});
            info("已记住，下次访问时显示入口");
        } catch(error){showError(error);}
    };
    elem("forget").onclick=()=>request("host",{pattern:site,enabled:false}).then(()=>info("已取消常驻"),showError);
}
const schema=[
    ["penColor","笔色","color","#c32631"],["penWidth","笔宽","number",3,1,50],
    ["pressureEnabled","数位笔压感","checkbox",true],["pressureSensitivity","压感灵敏度","number",50,1,100],
    ["scribbleEnabled","涂抹删除","checkbox",true],["holdShapeEnabled","停笔成形","checkbox",true],
    ["lassoRule","套索范围",{intersect:"相交",contain:"完全包含"},"intersect"],
    ["cas","符号计算","checkbox",true],["calculatorDecimalPlaces","小数位数","number",3,0,14],
    ["decimal","计算填答使用小数","checkbox",false],["overwriteWebAnswers","填写时允许替换已有答案","checkbox",false],
    ["formulaFont","公式字体",{stix2:"STIX Two",newcm:"New Computer Modern"},"stix2"],
    ["outputFormat","默认识别格式",{latex:"LaTeX",inlineMath:"行内公式",markdown:"Markdown 公式",mathAcademy:"Math Academy",calculator:"计算器",calculatorCas:"符号计算",calculatorDecimal:"小数",auto:"自动",text:"纯文本",markdownText:"Markdown",mermaid:"Mermaid"},"latex"],
    ["exitAfterRecognition","识别后自动退出","checkbox",false],
];
function display(state) {
    elem("identity").textContent=(state.label||tr("未登录 · 可离线书写和计算"))+(state.pending && state.account?tr(" · 偏好待同步"):"");
    elem("logout").disabled=!state.account;
    elem("prefs").replaceChildren();
    for(const [key,label,type,fallback,min,max] of schema) {
        const row=document.createElement("label");
        row.textContent=tr(label);
        const choices=typeof type==="object";
        const control=document.createElement(choices?"select":"input");
        if(choices) for(const [id,text] of Object.entries(type)) control.add(new Option(tr(text),id));
        else control.type=type;
        const prop=type==="checkbox"?"checked":type==="number"?"valueAsNumber":"value";
        if(min!==undefined) Object.assign(control,{min,max,required:true});
        control[prop]=state.preferences?.[key]??fallback;
        control.onchange=async()=>{
            if(!control.reportValidity()) return;
            try {
                const result=await request("preferences",{patch:{[key]:control[prop]}});
                info(!result.account?"已保存在本机":result.pending?"已保存在本机，等待同步":"偏好已同步");
            } catch(error){showError(error);}
        };
        row.append(control);
        elem("prefs").append(row);
    }
    const row=document.createElement("label");
    const checkbox=document.createElement("input");
    checkbox.type="checkbox";
    checkbox.disabled=true;
    row.textContent=english?"Automatically upload recognition logs (encrypted)":"自动上传识别日志（加密）";
    row.title=english?"Only inputs actually used in recognition, results and operation status. Applies to this browser and account.":"仅上传本次实际识别的图片、结果和操作状态。仅对本浏览器及当前账号生效。";
    row.append(checkbox);
    elem("prefs").append(row);
    void request("diagnostic-status").then(value=>{
        checkbox.checked=value.enabled===true;
        checkbox.disabled=!value.account;
    }).catch(showError);
    checkbox.onchange=async()=>{
        checkbox.disabled=true;
        try {
            const value=await request("diagnostic-setting",{enabled:checkbox.checked});
            checkbox.checked=value.enabled===true;
            info(english?"Saved on this device":"已保存在本机");
        } catch(error) {checkbox.checked=!checkbox.checked;showError(error);}
        finally {checkbox.disabled=false;}
    };
}
async function login(code){
    info("正在登录…");
    display(await request("login",{code}));
    elem("code").value="";
    info("已登录");
}
elem("account").onsubmit=event=>{event.preventDefault();login(elem("code").value.trim()).catch(showError);};
elem("invitation").onchange=async event=>{
    const [file]=event.target.files;
    event.target.value="";
    if(!file) return;
    let code;
    try {if(file.size<4096) code=JSON.parse(await file.text()).inviteCode;} catch {}
    if(typeof code!=="string" || !code.startsWith("AC-")) return info("无法读取批注邀请码文件");
    await login(code).catch(showError);
};
elem("logout").onclick=()=>request("logout").then(state=>{display(state);info("已退出，暂停自动登录");},showError);
request("status").then(display,showError);
personalOptions(request,english);
async function desktopStatus() {
    const {boardDesktop}=await chrome.storage.session.get("boardDesktop");
    if(boardDesktop && Date.now()-boardDesktop.at<65000) {
        elem("desktop").disabled=false;
        elem("desktop-state").textContent=tr("已连接桌面端 ")+boardDesktop.version+tr(" · 快捷键、启动、诊断和归档目录仅保存在本机");
    }
}
void desktopStatus();
chrome.storage.onChanged.addListener(()=>void desktopStatus());
elem("desktop").onclick=()=>request("desktop").then(()=>info("下次桌面连接时将打开设置，最长约 30 秒"),showError);
const shortcutSelect=elem("shortcut-mode");
async function shortcutStatus() {
    if(!chrome.commands?.getAll) {
        elem("shortcut").textContent=tr("请重新加载扩展以启用快捷键");
        return;
    }
    const key=(await chrome.commands.getAll()).find(c=>c.name==="annotate-page")?.shortcut;
    elem("shortcut").textContent=["Alt+W","Option+W","⌥W"].includes(key)?tr("批注快捷键 · ")+key:tr("请在浏览器的扩展快捷键设置中将默认批注设为 Alt+W。");
}
try {
    shortcutSelect.value=await getShortcutMode();
    shortcutSelect.disabled=false;
    await shortcutStatus();
} catch (error) {elem("shortcut").textContent=tr(error.message);}
shortcutSelect.onchange=async()=>{
    shortcutSelect.disabled=true;
    try {
        await chrome.storage.local.set({whiteboardShortcutMode:normalizeShortcutMode(shortcutSelect.value)});
        await shortcutStatus();
    } catch(error) {
        shortcutSelect.value=await getShortcutMode().catch(()=>"page");
        elem("shortcut").textContent=tr(error.message);
    } finally {shortcutSelect.disabled=false;}
};
chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==="local" && changes.whiteboardShortcutMode)
        shortcutSelect.value=normalizeShortcutMode(changes.whiteboardShortcutMode.newValue);
});

const pageClicks=elem("page-clicks");
const pageClickSite=elem("page-click-site");
async function refreshPageClicks() {
    const {whiteboardPageClicks,whiteboardPageClickSite}=await chrome.storage.local.get({
        whiteboardPageClicks:true,whiteboardPageClickSite:"math-academy"
    });
    pageClicks.checked=whiteboardPageClicks===true;
    pageClickSite.value=whiteboardPageClickSite==="math-academy"?"math-academy":"";
    pageClicks.disabled=false;
    pageClickSite.disabled=!pageClicks.checked;
}
pageClicks.onchange=async()=>{
    pageClicks.disabled=pageClickSite.disabled=true;
    try {
        await chrome.storage.local.set({whiteboardPageClicks:pageClicks.checked,
            whiteboardPageClickSite:pageClickSite.value||"math-academy"});
    } catch(error) {showError(error);}
    finally {await refreshPageClicks();}
};
pageClickSite.onchange=()=>chrome.storage.local.set({whiteboardPageClickSite:pageClickSite.value})
    .catch(showError);
chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==="local" && (changes.whiteboardPageClicks || changes.whiteboardPageClickSite))
        void refreshPageClicks().catch(showError);
});
void refreshPageClicks().catch(showError);

try {
    const { academyFocusMode } = await chrome.storage.local.get({ academyFocusMode: true });
    toggle.checked = academyFocusMode !== false;
    toggle.disabled = false;
} catch {
    status.textContent = tr("无法读取设置，请刷新后重试。");
}

toggle.addEventListener("change", async () => {
    const enabled = toggle.checked;
    toggle.disabled = true;
    status.textContent = tr("保存中…");
    try {
        await chrome.storage.local.set({ academyFocusMode: enabled });
        status.textContent = enabled ? tr("专注模式已开启。") : tr("专注模式已关闭。");
    } catch {
        toggle.checked = !enabled;
        status.textContent = tr("无法保存设置，请重试。");
    } finally {
        toggle.disabled = false;
    }
});
