import TomSelect from "tom-select";
import {providers,apiHostPermission} from "../../browser/board-provider-vault.mjs";

const wording={
    "识别服务":"Recognition service","服务来源":"Service source","账号服务 · DeepSeek":"Managed · DeepSeek",
    "个人 API":"Personal API","厂商":"Provider","接口地址":"API endpoint","模型":"Model",
    "允许 GraspMemoEdu 使用个人 API":"Let GraspMemoEdu use personal API","保存配置":"Save",
    "测试识别":"Test recognition","清除密钥":"Remove key","密钥加密保存在本机浏览器。个人 API 按厂商计费。":
    "The encrypted key stays in this browser. Personal API usage is billed by the provider."
};
export function personalOptions(request,english) {
    const el=id=>document.getElementById("api-"+id);
    const root=document.getElementById("personal-api");
    if(english) {
        for(const node of root.querySelectorAll("h2,strong,option,label,button,p"))
            for(const child of node.childNodes)if(child.nodeType===Node.TEXT_NODE && wording[child.textContent.trim()])
                child.textContent=wording[child.textContent.trim()];
    }
    const names={deepseek:"DeepSeek",openai:"OpenAI",google:"Google Gemini",anthropic:"Anthropic Claude",compatible:"OpenAI-compatible"};
    for(const [id,name] of Object.entries(names)) el("provider").add(new Option(name,id));
    let state;
    const info=(zh,en)=>el("status").textContent=english?en:zh;
    function fields() {
        const id=el("provider").value, entry=state?.profiles[id];
        el("endpoint").value=entry?.endpoint||providers[id].url;
        el("model").value=entry?.model||providers[id].model;
        el("key").value="";
        el("key").placeholder=entry?.hasKey?(english?"Saved ••••••":"已保存 ••••••"):"";
        el("remove").disabled=!entry?.hasKey;
    }
    const select=new TomSelect(el("provider"),{create:false,onChange:fields});
    function paint(next) {
        state=next;
        el("mode").value=state.mode;
        el("website").checked=state.website;
        select.setValue(state.active||"deepseek",true);
        fields();
        el("config").hidden=state.mode!=="personal";
    }
    function fail(error) {info("操作失败："+error.message,"Failed: "+error.message);}
    async function save(remove=false) {
        if(!state)return;
        const provider=el("provider").value, mode=remove?"shared":el("mode").value;
        const endpoint=el("endpoint").value;
        if(mode==="personal") {
            if(!await chrome.permissions.request({origins:[apiHostPermission(endpoint)]})) throw Error("API host permission denied.");
        }
        paint(await request("personal-save",{config:{mode,provider,endpoint,model:el("model").value,
            website:el("website").checked,apiKey:el("key").value,remove}}));
        info("已保存","Saved");
    }
    el("mode").onchange=()=> {
        el("config").hidden=el("mode").value!=="personal";
        if(el("config").hidden)void save().catch(error=>{paint(state);fail(error);});
        else info("填写或选择个人 API 后保存。","Configure and save a personal API.");
    };
    el("save").onclick=()=>void save().catch(fail);
    el("remove").onclick=()=>void save(true).catch(fail);
    el("test").onclick=async()=>{
        el("test").disabled=true;
        try {
            const c=document.createElement("canvas");c.width=220;c.height=110;
            const ctx=c.getContext("2d");ctx.fillStyle="white";ctx.fillRect(0,0,c.width,c.height);
            ctx.fillStyle="black";ctx.font="italic 54px serif";ctx.fillText("2+3",25,75);
            const result=await request("personal-test",{png:c.toDataURL("image/png")});
            info("识别结果 "+result.latex+" · "+result.upstreamMs+" ms","Recognition: "+result.latex+" · "+result.upstreamMs+" ms");
        } catch(error){fail(error);}
        finally{el("test").disabled=false;}
    };
    request("personal-status").then(paint,fail);
}
