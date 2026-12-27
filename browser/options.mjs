const toggle = document.getElementById("focus-mode");
const status = document.getElementById("save-status");
const elem=id=>document.getElementById(id);
async function request(action,props={}) {
    const reply=await chrome.runtime.sendMessage({scope:"whiteboard",action,...props});
    if(reply?.error) throw Error(reply.error);
    if(!reply || (action==="status" && !reply.result)) throw Error("扩展已更新，请重新加载扩展后打开设置");
    return reply.result;
}
const info=message=>{elem("notice").textContent=message;};
const showError=error=>info(error.message);
elem("version").textContent="v"+chrome.runtime.getManifest().version;
const website=document.querySelector('a[href*="whiteboard=connect"]');
website.onclick=async event=>{
    event.preventDefault();
    await chrome.storage.session.set({linkUntil:Date.now()+300000});
    await chrome.tabs.create({url:website.href});
};
const site=new URL(location.href).searchParams.get("site");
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
    ["cas","符号计算","checkbox",true],["calculatorDecimalPlaces","小数位数","number",6,0,14],
    ["decimal","计算填答使用小数","checkbox",false],["overwriteWebAnswers","填写时允许替换已有答案","checkbox",false],
    ["formulaFont","公式字体",{stix2:"STIX Two",newcm:"New Computer Modern"},"stix2"],
    ["outputFormat","默认识别格式",{latex:"LaTeX",inlineMath:"行内公式",markdown:"Markdown 公式",mathAcademy:"Math Academy",calculator:"计算器",calculatorCas:"符号计算",calculatorDecimal:"小数",auto:"自动",text:"纯文本",markdownText:"Markdown",mermaid:"Mermaid"},"latex"],
    ["ocrProvider","图文识别服务",{deepseek:"DeepSeek",openai:"OpenAI"},"deepseek"],
];
function display(state) {
    elem("identity").textContent=(state.label||"未登录 · 可离线书写和计算")+(state.pending && state.account?" · 偏好待同步":"");
    elem("logout").disabled=!state.account;
    elem("prefs").replaceChildren();
    for(const [key,label,type,fallback,min,max] of schema) {
        const row=document.createElement("label");
        row.textContent=label;
        const choices=typeof type==="object";
        const control=document.createElement(choices?"select":"input");
        if(choices) for(const [id,text] of Object.entries(type)) control.add(new Option(text,id));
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
async function desktopStatus() {
    const {boardDesktop}=await chrome.storage.session.get("boardDesktop");
    if(boardDesktop && Date.now()-boardDesktop.at<65000) {
        elem("desktop").disabled=false;
        elem("desktop-state").textContent="已连接桌面端 "+boardDesktop.version+" · 快捷键、启动、诊断和归档目录仅保存在本机";
    }
}
void desktopStatus();
chrome.storage.onChanged.addListener(()=>void desktopStatus());
elem("desktop").onclick=()=>request("desktop").then(()=>info("下次桌面连接时将打开设置，最长约 30 秒"),showError);
if(!chrome.commands?.getAll) elem("shortcut").textContent="请重新加载扩展以启用快捷键";
else chrome.commands.getAll().then(list=>{
    const key=list.find(c=>c.name==="annotate-page")?.shortcut;
    const alternate=list.find(c=>c.name==="annotate-alternate")?.shortcut;
    elem("shortcut").textContent=key?"全界面批注 · "+key:alternate?"Alt+W 未分配，使用备用键 "+alternate:"Math Academy 页面可按 Alt+Shift+W，其他站点请使用扩展按钮或设置快捷键";
}).catch(showError);

try {
    const { academyFocusMode } = await chrome.storage.local.get({ academyFocusMode: true });
    toggle.checked = academyFocusMode !== false;
    toggle.disabled = false;
} catch {
    status.textContent = "无法读取设置，请刷新后重试。";
}

toggle.addEventListener("change", async () => {
    const enabled = toggle.checked;
    toggle.disabled = true;
    status.textContent = "保存中…";
    try {
        await chrome.storage.local.set({ academyFocusMode: enabled });
        status.textContent = enabled ? "专注模式已开启。" : "专注模式已关闭。";
    } catch {
        toggle.checked = !enabled;
        status.textContent = "无法保存设置，请重试。";
    } finally {
        toggle.disabled = false;
    }
});
