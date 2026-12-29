import {validLanguage,chooseBoardLanguage} from "../../browser/board-language.mjs";
import {labels} from "./board-labels";
import edgeCss from "./edge-tools.css";
import {edgeTray} from "./edge-tools";
import {toolStrip,boardCommands,resultEditor,toolIcon,submitTools,formatChooser,resultRack} from "./tool-strip";
import {createIsolatedElement} from "@webext-core/isolated-element";
import css from "./host.css";
import {createEditor,rpc} from "./editor";
import {layout} from "./layout";
import {readInk,calculate,writeAnswers,chooseArea,cropImage,pinnedAnswers,choiceAnswer} from "./recognition";
import {siteAdapter} from "../../browser/sites.mjs";
import {graspRoot} from "../../browser/grasp-annotation.js";

const symbol=Symbol.for("annotation.whiteboard.host");
if(!globalThis[symbol] && !location.href.startsWith(graspRoot)) {
    globalThis[symbol]=mount().catch(error=>{delete globalThis[symbol];throw error;});
}
async function mount() {
    const academy=!!siteAdapter(location.href);
    const {isolatedElement:root,parentElement:host}=await createIsolatedElement({
        name:"div",mode:"closed",isolateEvents:true,css:{textContent:css+"\n"+edgeCss},
    });
    // A runtime update can invalidate the preceding isolated world without
    // removing its DOM. Retire that surface when reinjecting the new host.
    for(const retired of document.querySelectorAll("[data-annotation-board]")) retired.remove();
    host.setAttribute("data-annotation-board",chrome.runtime.getManifest().version);
    const life=new AbortController();
    const {signal}=life;
    const views=layout(academy,root,host);
    const boards=new Map();
    let {whiteboardLanguage:language}=await chrome.storage.local.get("whiteboardLanguage");
    const english=()=>language==="en";
    const tr=value=>labels.text(value,english());
    let picking;
    async function pick() {
        if(picking) return picking;
        picking=chooseBoardLanguage(root,language).then(async choice=>{
            if(choice) {
                await chrome.storage.local.set({whiteboardLanguage:choice});
                applyLanguage(choice);
            }
            return choice;
        }).finally(()=>{picking=undefined;});
        return picking;
    }
    function applyLanguage(choice) {
        if(!validLanguage(choice)) return;
        language=choice;
        root.lang=choice;
        labels.apply(root,english());
        dockState(!!mode);
        pins.setEnglish(english());
        for(const board of boards.values()) board.call("language",choice).catch(error=>message(error.message));
        for(let i=1;i<target.length;i++) target.options[i].textContent=english()?"Field "+i:"第 "+i+" 空";
        if(!formats.hidden && !busy) chooseFormat(currentKind,currentSubmit);
    }
    function languageChanged(changes,area) {
        if(area==="local" && changes.whiteboardLanguage) applyLanguage(changes.whiteboardLanguage.newValue);
    }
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
        if(glyphs[text]) toolIcon(button,glyphs[text]);
        button.addEventListener("click",event=>{
            if(!event.isTrusted) return;
            Promise.resolve().then(run).catch(error=>message(error.message));
        });
        return button;
    }
    let dock, dockButton;
    const attach=Symbol.for("annotation.whiteboard.academyAttach");
    const glyphs={"目录":"file","换侧":"size"};
    const launch=action(root,"白板",()=>open("paper"));
    launch.className="launch";
    toolIcon(launch,"draw");
    launch.classList.toggle("academy",academy);
    function dockState(opened) {
        launch.hidden=opened || !!dock;
        const label=tr(opened?"收起白板":"白板");
        launch.title=label;
        if(!dock) return;
        dock.host.toggleAttribute("data-drawing",opened);
        dockButton.title=label;
        dockButton.setAttribute("aria-label",label);
    }
    if(academy) {
        globalThis[attach]=next=>{
            dockButton?.remove();
            dock?.host.removeAttribute("data-tools");
            dock=next;
            if(dock) {
                dock.host.setAttribute("data-tools","");
                dockButton=action(dock.root,"白板",()=>{
                    dock.close();
                    if(!section.hidden) close();
                    else return open("paper");
                });
                dockButton.id="board";
                toolIcon(dockButton,"draw");
            }
            dockState(!!mode);
        };
        globalThis[Symbol.for("annotation.whiteboard.academyDock")]?.();
    }
    const section=node("section",root);
    section.setAttribute("aria-label","AnnotationCapture 白板");
    section.hidden=true;
    const area=node("main",section);
    const pins=resultRack(section);
    const commands=node("div",section);
    const tray=edgeTray(commands,"top","展开白板操作");
    const strip=toolStrip(commands);
    const tools=node("header",commands);
    const tool=(text,icon,run,title=text)=>{
        const button=action(tools,text,run,title);
        toolIcon(button,icon);
        return button;
    };
    const paper=tool("分栏","browser",()=>open("paper"));
    const overlay=tool("批注","screen",()=>open("page"),"全界面批注 · Alt+W");
    const pointer=tool("指针","position",()=>{permanent=!permanent;pass(permanent);},"操作网页，按住空格临时切换");
    const submit=tool(submitTools.submit[1],submitTools.submit[0],()=>recognition("fill",true),"提交 · 填入当前题目，使用原站判题");
    submit.classList.add("primary");
    submit.hidden=!academy;
    const formula=tool("识别","ocr",()=>chooseFormat(),"识别 · Ctrl+Shift+Enter");
    if(!academy) formula.classList.add("primary");
    const extra=tool("更多","setting",()=>{});
    tool("关闭","close",close);
    function shelf(trigger,click=false) {
        const pane=node("div",commands);
        strip.extend(trigger,pane,click);
        return pane;
    }
    const common={local:(zh,en)=>labels.local(zh,en,english()),preferences:()=>preferences,save:setPreferences,report:message};
    const more=shelf(extra,true);
    const side=action(more,academy?"目录":"换侧",()=>side.setAttribute("aria-pressed",String(views.toggle())));
    const actions=boardCommands(strip,{...common,submit,recognize:formula,more,run:{
        submitRegion:()=>chooseFormat("ink",true),
        submitDecimal:()=>recognition("computeFill",true,null,"calculatorDecimal"),
        review:()=>recognition("fill"), computeFill:()=>recognition("computeFill"),
        selection:()=>recognition("fill",true),
        region:()=>chooseFormat("ink"), screen:()=>chooseFormat("screen"),
        decimal:()=>recognition("preferred",false,null,"calculatorDecimal"),
        calculate:()=>recognition("calculate"), preferred:()=>recognition("preferred"),
        expression:()=>{strip.hide();result("",null);editor.focus();},
        language:pick, settings:()=>rpc("options"), export:exportInk,
    }});
    const {target,screen}=actions;
    screen.title=tr("仅上传手动选择的屏幕区域，需要通过扩展按钮授权当前标签页");
    more.querySelector('[data-ink-action="settings"]').title=tr("白板账号、偏好与网站授权");
    const transfer=action(tools,"复制到页面",copy);
    transfer.hidden=true;
    function exportInk() {
        const link=node("a",root);
        const current=Array.from(boards.values()).filter(item=>item.page===page);
        const url=URL.createObjectURL(new Blob([JSON.stringify(current.map(item=>item.export()))],{type:"application/json"}));
        link.href=url;link.download="whiteboard.json";link.click();link.remove();
        setTimeout(()=>URL.revokeObjectURL(url),10000);
    }
    const footer=node("div",commands);
    footer.className="inkDetail";
    footer.hidden=true;
    const formats=node("div",footer);
    formats.className="inkShelf";
    formats.hidden=true;
    let currentKind,currentSubmit;
    function chooseFormat(kind,forSubmit=false) {
        currentKind=kind; currentSubmit=forSubmit;
        if(busy || !mode) return;
        strip.hide();
        const select=formatChooser(formats,{preferences,english:english(),submit:forSubmit,save:setPreferences,
            confirm:tr(forSubmit?"提交":kind?"开始框选":active().selected?"识别选区":"开始识别"),
            run:format=>recognition(forSubmit?(format==="latex"?"fill":"computeFill"):"preferred",forSubmit,kind,format),
            cancel:returnToInk,report:message});
        formats.hidden=footer.hidden=false;
        tray.near(true);
        select.focus({preventScroll:true});
    }
    function returnToInk() {
        review.close();
        formats.hidden=footer.hidden=true;
        binding=undefined;
        strip.hide();
        tray.hide();
        active()?.iframe.focus({preventScroll:true});
    }
    const lost=action(footer,"定位未匹配笔迹",async()=>{
        if(confirm(tr("将未匹配的原稿放回当前视口原位置？"))) await active().relocate();
    });
    lost.hidden=true;
    const typeset=source=>active().call("typeset",source);
    const review=resultEditor(footer,{...common,typeset,back:returnToInk,pin,
        insert:text=>active().call("insert",text),
        calculate:(source,places)=>calculate(source,places,preferences.cas!==false),
        fill:(op,text)=>send(text,op)});
    const {editor}=review;
    const status=node("output",section);
    status.setAttribute("role","status");
    let clearStatus;
    function message(text){
        status.textContent=tr(text);
        if(text && section.hidden) {
            // A failed startup closes the pane. Keep its error accessible
            // on the existing launch control instead of hiding the reason.
            const button=dockButton||launch;
            button.title=tr("白板")+" · "+tr(text);
        }
        clearTimeout(clearStatus);
        if(text) clearStatus=setTimeout(()=>{status.textContent="";},5500);
    }
    function result(text,op) {
        binding=op;
        formats.hidden=true;
        footer.hidden=false;
        review.open(text,op,{canFill:!!op?.answers});
        tray.near(true);
        tray.near(false);
    }
    function pass(value) {
        passing=permanent || value;
        pointer.setAttribute("aria-pressed",String(passing));
        if(mode==="page") active()?.show(true,passing);
    }
    function selection(which,selected) {
        if(mode!==which) return;
        actions.update({canSubmit:academy,canCalculate:true,canSubmitCalculation:true,canFill:academy,hasSelection:selected});
        transfer.hidden=!selected;
        transfer.textContent=tr(which==="page"?"复制到白板":"复制到页面");
        transfer.title=transfer.textContent;toolIcon(transfer,"copy");
        formula.title=tr(selected?"识别选区":"识别 · Ctrl+Shift+Enter");
    }
    function setPreferences(patch) {
        Object.assign(preferences,patch);
        if("calculatorDecimalPlaces" in patch) review.reset();
        for(const board of boards.values()) board.call("preferences",patch).catch(error=>message(error.message));
        return rpc("preferences",{patch});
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
    function pin(card) {
        const from=page;
        const fill=async index=>{
            if(busy || from!==page || !mode) return;
            busy=true;
            const now=++operation;
            try {
                const op=await pinnedAnswers(from,card,target.value,index);
                if(now!==operation || from!==page) return;
                const count=await writeAnswers(op,op.text,preferences.overwriteWebAnswers,english());
                if(now===operation) message(english()?`Filled and verified ${count} fields. Review on the site.`:"已填入并回读 "+count+" 项。请核对后使用原站判题");
            } catch(error) {message(error.message);}
            finally {busy=false;}
        };
        pins.pin({...card,typeset,fill:card.identity?()=>fill():undefined,fillPart:card.identity?fill:undefined,insert:()=>active().call("insert",card.text).catch(error=>message(error.message)),edit:()=>{
            formats.hidden=true;
            const board=active();
            if(card.choice && card.identity && board && from===page) {
                const request=operation;
                void board.call("revision").then(revision=>{
                    if(request!==operation || from!==page || board!==active()) return;
                    result(card.text,{...card,page:from,mode,revision,pinned:card});
                    editor.focus({preventScroll:true});
                }).catch(error=>message(error.message));
            } else {
                result(card.text,{...card,answers:undefined});
                editor.focus({preventScroll:true});
            }
        }});
    }
    async function send(text,op=binding) {
        if(!op?.answers || op.page!==page || op.mode!==mode || await active().call("revision")!==op.revision || op!==binding)
            throw Error("笔迹或页面已变化，请重新识别");
        let pending=op;
        if(op.pinned) {
            const value=choiceAnswer(op.pinned.choice,text);
            if(!value) throw Error("请填写题目中的单个有效选项");
            pending=await pinnedAnswers(page,op.pinned,target.value);
            if(binding!==op || page!==op.page) return;
            text=value;
        }
        const count=await writeAnswers(pending,text,preferences.overwriteWebAnswers,english());
        if(binding!==op) return;
        binding=undefined;
        message(english()?`Filled and verified ${count} fields. Review on the site.`:"已填入并回读 "+count+" 项。请核对后使用原站判题");
        return true;
    }
    async function region(kind,board) {
        tray.hide();
        let box;
        try {box=await chooseArea(root,signal);}
        finally {board.iframe.focus({preventScroll:true});}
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
    async function recognition(action,direct=false,kind,format) {
        if(busy) return;
        strip.hide();
        if(action!=="preferred") formats.hidden=true;
        review.close();
        footer.hidden=formats.hidden;
        busy=true;
        const now=++operation, board=active();
        const start=performance.now();
        binding=undefined;
        try {
            const image=kind?await region(kind,board):await board.snapshot();
            if(now!==operation) return;
            message("正在识别…");
            const request={...preferences};
            if(format) {
                request.outputFormat=format;
                request.decimal=format==="calculatorDecimal";
            }
            const data=await readInk({page,image,mode,action,target:target.value,preferences:request});
            if(now!==operation || image.revision!==await board.call("revision")) throw Error("原稿已更新，请重新识别");
            if(!direct && action!=="preferred" && action!=="calculate")
                result(data.text,{...data,page,mode,revision:image.revision});
            const summary=tr(data.warning) || (data.answers?(english()?"Fields ":"依次对应 ")+
                data.answers.map(a=>a.id).join(english()?", ":"、"):tr("识别完成"));
            message(summary+" · "+Math.round(performance.now()-start)+" ms");
            if(direct && data.answers) {
                binding={...data,page,mode,revision:image.revision};
                await send(data.text);
                returnToInk();
            } else if(!direct && (action==="preferred" || action==="calculate") &&
                (action==="calculate" || !preferences.exitAfterRecognition || data.review)) {
                pin(data);
                returnToInk();
            } else if(action==="preferred" && !data.warning) {
                try {
                    await navigator.clipboard.writeText(data.text);
                    if(now!==operation) return;
                    if(preferences.exitAfterRecognition) close();
                    else message("已复制识别结果");
                } catch {
                    pin(data);
                    returnToInk();
                    message("浏览器未允许自动复制，请在识别结果中点复制");
                }
            }
        } finally {busy=false;}
    }
    function escape() {
        if(strip.hide()) return;
        if(!footer.hidden) {returnToInk();return;}
        if(passing) {permanent=false;pass(false);return;}
        close();
    }
    root.addEventListener("keydown",event=>{
        if(event.key==="Escape" && !event.defaultPrevented && !event.isComposing && mode) {
            event.preventDefault();
            escape();
        }
    });
    window.addEventListener("pointermove",event=>{
        if(mode==="page" && passing && !event.buttons) tray.near(event.clientY<=32);
    },{signal,passive:true});
    function close() {
        strip.hide();
        tray.hide();
        section.inert=false;
        generation++;operation++;binding=undefined;review.close();
        for(const board of boards.values()) {
            board.show(false);
            board.call("cancelPlace").catch(()=>{});
        }
        mode=undefined;views.show(null);
        section.hidden=true;dockState(false);
        clearInterval(tracking);
    }
    async function open(next,linking=false) {
        if(!validLanguage(language) && !await pick()) return;
        if(mode===next && !section.hidden && !linking) {active()?.show(true,false);permanent=false;pass(false);return;}
        const request=++generation;
        operation++;
        const context=Promise.all([rpc("context"),rpc("status")]);
        if(!mode) {
            section.inert=true;
            section.hidden=false;
            dockState(true);
            views.show(next);
            message("正在恢复白板…");
        }
        const [info,settings]=await context.catch(error=>{
            if(generation===request && !mode) close();
            throw error;
        });
        if(generation!==request || detached) return;
        const reset=page!==info.page;
        if(reset) {
            pins.clear();
            const count=academy && !info.submitted?await rpc("targets").catch(()=>0):0;
            if(generation!==request || detached) return;
            actions.fields(count,true);
        }
        preferences=settings.preferences||{};
        review.reset();
        if(!boards.has(next)) boards.set(next,createEditor(next,area,host,{
            message,pass,language:()=>language,close:escape,selection,topEdge:tray.near,recognize:()=>chooseFormat(),
            preferences:patch=>setPreferences(patch).catch(error=>message(error.message)),
            missing:n=>{lost.hidden=!n;if(n) footer.hidden=false;lost.textContent=english()?`Recover ${n} objects`:"定位 "+n+" 个未匹配对象";},
        }));
        const board=boards.get(next);
        // Linking must flush and load the account's own journal, but the
        // pointer can already be over an action on the same question.
        const keepTools=linking && mode===next && info.guestPage===page;
        if(!keepTools) {
            strip.hide();tray.hide();dockState(true);section.hidden=false;
            views.show(next);
        }
        labels.apply(root,english());
        message("正在恢复白板…");
        try {
            await board.load(info.page,preferences);
            if(generation!==request) return;
            section.inert=false;
            mode=next;page=info.page;
            review.close();formats.hidden=footer.hidden=true;binding=undefined;permanent=passing=false;
            for(const item of boards.values()) item.show(item===board,false);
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
        } catch(error) {
            if(generation===request) {
                // A failed first handshake leaves a permanently rejected promise.
                // Retry with a new frame only when no draft has been opened.
                if(!board.page && boards.get(next)===board) {
                    boards.delete(next);
                    board.dispose();
                }
                close();
                message(error.message);
            }
            throw error;
        }
        // A compositor or presentation failure cannot undo a restored scene.
        // Keep the board and its journal available and report that failure in
        // the active pane, even if the iframe's message port stalls.
        if(generation===request && !document.hidden) {
            try {await board.call("present");}
            catch(error) {if(generation===request && mode===next && !busy) message(error.message);}
        }
    }
    async function check() {
        if(!chrome.runtime?.id) return dispose();
        if(!mode || document.hidden || checking) return;
        checking=true;
        try {
            const info=await rpc("context");
            if(info.page!==page && mode) {
                if(info.guestPage===page) {
                    if(!busy) await open(mode,true);
                } else {
                    const previous=mode;
                    close();
                    await open(previous);
                }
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
    const observer=new MutationObserver(records=>{
        const contentChanged=records.some(record=>record.type!=="attributes");
        const completion=document.getElementById("finalScreen");
        if(contentChanged || (completion && records.some(record=>record.target.contains(completion)))) views.refresh();
        if(contentChanged) position();
    });
    observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,
        attributeFilter:["hidden","class","style"]});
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
        chrome.storage?.onChanged?.removeListener(languageChanged);
        life.abort();observer.disconnect();resize.disconnect();views.reset();
        for(const board of boards.values()) board.dispose();
        if(academy) {
            globalThis[attach]?.(null);
            delete globalThis[attach];
        }
        host.remove();
        delete globalThis[symbol];
        if(chrome.runtime?.id) chrome.runtime.onMessage.removeListener(listener);
    }
    views.show(null);
    applyLanguage(language);
    chrome.storage.onChanged.addListener(languageChanged);
    chrome.runtime.onMessage.addListener(listener);
    window.addEventListener("pagehide",e=>{if(!e.persisted) dispose();},{signal});
    return {open,dispose};
}
