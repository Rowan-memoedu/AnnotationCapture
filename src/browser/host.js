import {createIsolatedElement} from "@webext-core/isolated-element";
import css from "./host.css";
import {createEditor,rpc} from "./editor";
import {layout} from "./layout";
import {readInk,calculate,writeAnswers,chooseArea,cropImage} from "./recognition";
import {siteAdapter} from "../../browser/sites.mjs";
import {graspRoot} from "../../browser/grasp-annotation.js";

const symbol=Symbol.for("annotation.whiteboard.host");
if(!globalThis[symbol] && !location.href.startsWith(graspRoot)) {
    globalThis[symbol]=mount().catch(error=>{delete globalThis[symbol];throw error;});
}
async function mount() {
    const academy=!!siteAdapter(location.href);
    const {isolatedElement:root,parentElement:host}=await createIsolatedElement({
        name:"div",mode:"closed",isolateEvents:true,css:{textContent:css},
    });
    host.setAttribute("data-annotation-board",chrome.runtime.getManifest().version);
    const life=new AbortController();
    const {signal}=life;
    const views=layout(academy,root,host);
    const boards=new Map();
    let page,mode,passing=false,permanent=false,operation=0,busy=false,binding,detached=false;
    let preferences={},generation=0,tracking,raf,checking=false;
    const active=()=>boards.get(mode);
    function node(tag,parent,text) {
        const el=document.createElement(tag);
        if(text) el.textContent=text;
        parent.append(el);
        return el;
    }
    function action(parent,text,run,title=text) {
        const button=node("button",parent,text);
        button.type="button";
        button.title=title;
        button.addEventListener("click",event=>{
            if(!event.isTrusted) return;
            Promise.resolve().then(run).catch(error=>message(error.message));
        });
        return button;
    }
    const launch=action(root,"白板",()=>open("paper"));
    launch.className="launch";
    const section=node("section",root);
    section.setAttribute("aria-label","AnnotationCapture 白板");
    section.hidden=true;
    const header=node("header",section);
    node("strong",header,"白板");
    const paper=action(header,"分栏",()=>open("paper"));
    const overlay=action(header,"批注",()=>open("page"),"全界面批注 · Alt+W");
    const pointer=action(header,"指针",()=>{permanent=!permanent;pass(permanent);},"操作网页，按住空格临时切换");
    const side=action(header,academy?"目录":"换侧",()=>side.setAttribute("aria-pressed",String(views.toggle())));
    action(header,"设置",()=>rpc("options"),"白板账号、偏好与网站授权");
    action(header,"关闭",close);
    const area=node("main",section);
    const footer=node("footer",section);
    const tools=node("div",footer);
    tools.className="actions";
    const submit=action(tools,"提交",()=>recognition("fill",true),"识别并填入当前题目，不触发判题");
    submit.className="primary";
    const prepare=action(tools,"识别填答",()=>recognition("fill"),"识别后检查并修改答案");
    const computed=action(tools,"计算填答",()=>recognition("computeFill"));
    const target=node("select",tools);
    target.title="答题框";
    for(const item of [submit,prepare,computed,target]) item.hidden=!academy;
    const formula=action(tools,"识别公式",()=>recognition(academy?"academy":"read"));
    if(!academy) formula.className="primary";
    action(tools,"计算",()=>recognition("calculate"));
    const transfer=action(tools,"复制到页面",copy);
    transfer.hidden=true;
    const extra=action(tools,"更多",()=>{more.hidden=!more.hidden;extra.setAttribute("aria-pressed",String(!more.hidden));});
    const more=node("div",footer);
    more.hidden=true;more.className="actions";
    action(more,"识别文字",()=>recognition("readText"));
    action(more,"按偏好识别",()=>recognition("preferred"));
    action(more,"原始 LaTeX",()=>recognition("read"));
    action(more,"框选笔迹",()=>recognition("read",false,"ink"));
    const partial=action(more,"框选提交",()=>recognition("fill",true,"ink"));
    partial.hidden=!academy;
    action(more,"框选网页识别",()=>recognition("read",false,"screen"),"仅上传手动选择的屏幕区域，需要通过扩展按钮授权当前标签页");
    action(more,"输入原式",()=>result("",null));
    action(more,"导出原稿",()=>{
        const link=node("a",root);
        const url=URL.createObjectURL(new Blob([JSON.stringify(Array.from(boards.values(),item=>item.export()))],{type:"application/json"}));
        link.href=url;link.download="whiteboard.json";link.click();link.remove();
        setTimeout(()=>URL.revokeObjectURL(url),10000);
    });
    const lost=action(footer,"定位未匹配笔迹",async()=>{
        if(confirm("将未匹配的原稿放回当前视口原位置？")) await active().relocate();
    });
    lost.hidden=true;
    const panel=node("div",footer);
    panel.className="result";
    panel.hidden=true;
    const editor=node("textarea",panel);
    editor.rows=2;editor.maxLength=8192;
    editor.setAttribute("aria-label","识别结果与原式");
    const write=action(panel,"填入",send);
    write.className="primary";
    action(panel,"复制",async()=>{await navigator.clipboard.writeText(editor.value);message("已复制");});
    action(panel,"写回",()=>active().call("insert",editor.value));
    action(panel,"精确值",()=>evaluate());
    const decimals=node("input",panel);
    decimals.type="number";decimals.min="0";decimals.max="14";decimals.value="6";decimals.title="小数位数";
    decimals.onchange=()=>setPreferences({calculatorDecimalPlaces:precision()});
    action(panel,"小数",()=>evaluate(precision()));
    action(panel,"收起",()=>{panel.hidden=true;binding=undefined;});
    const status=node("output",footer);
    status.setAttribute("role","status");
    function message(text){status.textContent=text;}
    function precision() {
        const n=decimals.valueAsNumber;
        if(!Number.isInteger(n) || n<0 || n>14) throw Error("小数位数应在 0–14 之间");
        return n;
    }
    function result(text,op) {
        binding=op;write.hidden=!op;
        panel.hidden=false;editor.value=text;
        editor.rows=Math.max(2,Math.min(7,text.split("\n").length));
    }
    async function evaluate(places) {
        const source=editor.value.trim();
        const now=operation;
        const output=await calculate(source,places,preferences.cas!==false);
        if(now!==operation || source!==editor.value.trim()) throw Error("原式已经变化");
        editor.value=output;
        message(source+" = "+output);
    }
    function pass(value) {
        passing=permanent || value;
        pointer.setAttribute("aria-pressed",String(passing));
        if(mode==="page") active()?.show(true,passing);
    }
    function selection(which,selected) {
        if(mode!==which) return;
        transfer.hidden=!selected;
        transfer.textContent=which==="page"?"复制到白板":"复制到页面";
        formula.textContent=selected?"识别选区":"识别公式";
    }
    function setPreferences(patch) {
        Object.assign(preferences,patch);
        for(const board of boards.values()) board.call("preferences",patch).catch(error=>message(error.message));
        rpc("preferences",{patch}).catch(()=>message("偏好尚未同步"));
    }
    async function copy() {
        const source=active();
        if(!source.selected) return;
        const from=page;
        const snapshot=await source.snapshot();
        await open(mode==="paper"?"page":"paper");
        if(page!==from || source===active() || !source.selected || await source.call("revision")!==snapshot.revision)
            throw Error("选区已经改变，请重新选择");
        await active().call("place",snapshot.scene);
        message("移动到目标位置，单击放置。Esc 取消");
    }
    async function send() {
        const op=binding;
        if(!op?.answers || op!==binding || op.page!==page || op.mode!==mode || await active().call("revision")!==op.revision)
            throw Error("笔迹或页面已变化，请重新识别");
        write.disabled=true;
        try {
            const count=await writeAnswers(op,editor.value,preferences.overwriteWebAnswers);
            if(binding!==op) return;
            binding=undefined;write.hidden=true;
            message("已填入并回读 "+count+" 项。请核对后使用原站判题");
        } finally {write.disabled=false;}
    }
    async function region(kind,board) {
        const box=await chooseArea(root,signal);
        const revision=await board.call("revision");
        if(kind==="screen") {
            section.style.visibility="hidden";
            try {
                await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                const png=await rpc("capture");
                return {...await cropImage(png,box,{left:0,top:0,width:innerWidth,height:innerHeight}),revision};
            } finally {section.style.visibility="";}
        }
        const frame=board.iframe.getBoundingClientRect();
        const {png,geometry}=await board.call("snapshot");
        return {...await cropImage(png,box,{left:frame.left+geometry.left,top:frame.top+geometry.top,width:geometry.width,height:geometry.height}),revision};
    }
    async function recognition(action,direct=false,kind) {
        if(busy) return;
        busy=true;
        const now=++operation, board=active();
        const start=performance.now();
        binding=undefined;write.hidden=true;
        try {
            const image=kind?await region(kind,board):await board.snapshot();
            if(now!==operation) return;
            message("正在识别…");
            const data=await readInk({page,image,mode,action,target:target.value,preferences});
            if(now!==operation || image.revision!==await board.call("revision")) throw Error("原稿已更新，请重新识别");
            result(data.text,data.answers?{...data,page,mode,revision:image.revision}:null);
            message((data.warning || (data.answers?"依次对应 "+data.answers.map(a=>a.id).join("、"):"识别完成"))+" · "+Math.round(performance.now()-start)+" ms");
            if(action==="calculate") await evaluate();
            if(direct && data.answers) await send();
        } finally {busy=false;}
    }
    function close() {
        generation++;operation++;binding=undefined;
        for(const board of boards.values()) {
            board.show(false);
            board.call("cancelPlace").catch(()=>{});
        }
        mode=undefined;views.show(null);
        section.hidden=true;launch.hidden=false;
        clearInterval(tracking);
    }
    async function open(next) {
        if(mode===next && !section.hidden) {active()?.show(true,false);permanent=false;pass(false);return;}
        const request=++generation;
        operation++;
        const [info,settings]=await Promise.all([rpc("context"),rpc("status")]);
        if(generation!==request || detached) return;
        const reset=page!==info.page;
        if(reset) {
            target.replaceChildren(new Option("自动定位",""));
            if(academy && !info.submitted) {
                const count=await rpc("targets").catch(()=>0);
                for(let i=1;i<=count;i++) target.add(new Option("第 "+i+" 空","s"+i));
            }
        }
        preferences=settings.preferences||{};
        decimals.value=String(preferences.calculatorDecimalPlaces??6);
        if(!boards.has(next)) boards.set(next,createEditor(next,area,host,{
            message,pass,close,selection,preferences:setPreferences,
            missing:n=>{lost.hidden=!n;lost.textContent="定位 "+n+" 个未匹配对象";},
        }));
        const board=boards.get(next);
        launch.hidden=true;section.hidden=false;
        views.show(next);
        message("正在恢复白板…");
        try {
            await board.load(info.page,preferences);
            if(generation!==request) return;
            mode=next;page=info.page;
            panel.hidden=true;binding=undefined;permanent=passing=false;
            for(const item of boards.values()) item.show(item===board,false);
            await board.call("present");
            if(generation!==request) return;
            pointer.hidden=next!=="page";
            side.hidden=next==="page";lost.hidden=true;
            paper.setAttribute("aria-pressed",String(mode==="paper"));
            overlay.setAttribute("aria-pressed",String(mode==="page"));
            pointer.setAttribute("aria-pressed","false");
            selection(mode,board.selected);
            message(settings.label?"":"未登录，可书写、保存和计算。在设置中开通识别");
            clearInterval(tracking);
            tracking=setInterval(check,900);
            position();
        } catch(error) {views.reset();message(error.message);throw error;}
    }
    async function check() {
        if(!chrome.runtime?.id) return dispose();
        if(!mode || document.hidden || checking) return;
        checking=true;
        try {
            const info=await rpc("context");
            if(info.page!==page && mode) {
                const previous=mode;
                close();
                await open(previous);
            }
        } catch(error) {message(error.message);}
        finally {checking=false;}
    }
    function position() {
        if(!raf && mode==="page") raf=requestAnimationFrame(()=>{raf=0;active()?.reposition();});
    }
    const handle=node("div",section);
    handle.className="handle";handle.role="separator";handle.tabIndex=0;handle.title="拖动调整白板宽度";
    handle.onpointerdown=e=>handle.setPointerCapture(e.pointerId);
    handle.onpointermove=e=>{if(handle.hasPointerCapture(e.pointerId)) views.resize(e.clientX);};
    handle.onkeydown=e=>{
        if(e.key==="ArrowLeft" || e.key==="ArrowRight") views.resize(handle.getBoundingClientRect().left+(e.key==="ArrowLeft"?-24:24));
    };
    const observer=new MutationObserver(position);
    observer.observe(document.body,{childList:true,subtree:true,characterData:true});
    const resize=new ResizeObserver(position);
    resize.observe(document.body);
    window.addEventListener("scroll",position,{capture:true,passive:true,signal});
    window.addEventListener("resize",()=>{views.show(mode);position();},{signal});
    document.addEventListener("fullscreenchange",()=>views.show(mode),{signal});
    document.addEventListener("visibilitychange",check,{signal});
    window.addEventListener("blur",()=>pass(false),{signal});
    window.addEventListener("keyup",e=>{if(e.code==="Space" && passing) pass(false);},{signal});
    window.addEventListener("keydown",e=>{
        // Existing unpacked installs can leave new commands unassigned. In the
        // site host reserve only the fallback, never the user's Alt+W binding.
        if(academy && e.isTrusted && !e.defaultPrevented && !e.isComposing &&
           e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code==="KeyW") {
            e.preventDefault();
            if(!e.repeat) void open("page").catch(error=>message(error.message));
            return;
        }
        if(!mode || e.isComposing || e.target.closest?.("input,textarea,select,[contenteditable=true]")) return;
        if(e.key==="Escape" && passing) {permanent=false;pass(false);}
    },{signal});
    function listener(msg,_sender,reply) {
        if(msg?.board==="dispose") {dispose();reply(true);return;}
        if(msg?.board!=="open") return;
        open(msg.mode).then(()=>reply(true),error=>{message(error.message);reply(false);});
        return true;
    }
    const heartbeat=setInterval(()=>{if(!chrome.runtime?.id) dispose();},2000);
    function dispose() {
        if(detached) return;
        detached=true;
        clearInterval(heartbeat);clearInterval(tracking);
        life.abort();observer.disconnect();resize.disconnect();views.reset();
        for(const board of boards.values()) board.dispose();
        host.remove();
        delete globalThis[symbol];
        if(chrome.runtime?.id) chrome.runtime.onMessage.removeListener(listener);
    }
    views.show(null);
    chrome.runtime.onMessage.addListener(listener);
    window.addEventListener("pagehide",e=>{if(!e.persisted) dispose();},{signal});
    return {open,dispose};
}
