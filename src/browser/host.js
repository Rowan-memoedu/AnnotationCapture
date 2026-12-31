import {validLanguage,chooseBoardLanguage} from "../../browser/board-language.mjs";
import {labels} from "./board-labels";
import edgeCss from "./edge-tools.css";
import {edgeTray,edgeTab} from "./edge-tools";
import {toolStrip,boardCommands,resultEditor,toolIcon,submitTools,resultRack,recognitionFeedback} from "./tool-strip";
import {recognizeCapture} from "./area";
import {captureTab} from "./capture-page";
import {createIsolatedElement} from "@webext-core/isolated-element";
import css from "./host.css";
import {createEditor,rpc} from "./editor";
import {layout} from "./layout";
import {readInk,calculate,writeAnswers,pinnedAnswers} from "./recognition";
import {calculateWhiteboardResult,warmWhiteboardCalculator} from "../main/whiteboardCalculator";
import {numericDisplay} from "../main/formulaOutput";
import {siteAdapter} from "../../browser/sites.mjs";
import {graspRoot} from "../../browser/grasp-annotation.js";
import {getShortcutMode,normalizeShortcutMode} from "../../browser/shortcut-mode.mjs";
import {academyInteraction} from "./academy-interaction";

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
    document.addEventListener("securitypolicyviolation",event=>{
        // Restrictive sites may allow the isolated extension frame but block
        // data-URI masks on the page-side toolbar. Keep those tools readable.
        if(event.disposition==="enforce" && /^(?:img-src|default-src)$/.test(event.effectiveDirective) &&
            /^data(?::|$)/.test(event.blockedURI)) host.setAttribute("data-ink-text-icons","");
    },{signal});
    const views=layout(academy,root,host);
    const boards=new Map();
    let {whiteboardLanguage:language,whiteboardShortcutMode,whiteboardPageClicks,whiteboardPageClickSite}=await chrome.storage.local.get(
        ["whiteboardLanguage","whiteboardShortcutMode","whiteboardPageClicks","whiteboardPageClickSite"]);
    let shortcutMode=normalizeShortcutMode(whiteboardShortcutMode);
    const interaction=academy?academyInteraction(host,signal,scheduleCheck):undefined;
    const directClicks=()=>academy && whiteboardPageClicks!==false &&
        (whiteboardPageClickSite??"math-academy")==="math-academy";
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
        bottomTab.title=english()?"Drawing tools":"展开绘图工具";
        bottomTab.setAttribute("aria-label",bottomTab.title);
        updateShortcutTitles();
        dockState(!!mode);
        pins.setEnglish(english());
        for(const board of boards.values()) board.call("language",choice).catch(error=>message(error.message));
        for(let i=1;i<target.length;i++) target.options[i].textContent=english()?"Field "+i:"第 "+i+" 空";
    }
    function languageChanged(changes,area) {
        if(area!=="local") return;
        if(changes.whiteboardLanguage) applyLanguage(changes.whiteboardLanguage.newValue);
        if(changes.whiteboardShortcutMode) {
            shortcutMode=normalizeShortcutMode(changes.whiteboardShortcutMode.newValue);
            updateShortcutTitles();
        }
        if(changes.whiteboardPageClicks || changes.whiteboardPageClickSite) {
            if(changes.whiteboardPageClicks) whiteboardPageClicks=changes.whiteboardPageClicks.newValue;
            if(changes.whiteboardPageClickSite) whiteboardPageClickSite=changes.whiteboardPageClickSite.newValue;
            syncInteraction();
            rememberMode();
        }
    }
    let page,mode,passing=false,permanent=false,operation=0,busy=false,binding,detached=false;
    let preferences={},generation=0,tracking,raf,checking=false,contextTimer;
    let boundRoot,waitingForQuestion=false;
    const active=()=>boards.get(mode);
    function syncInteraction() {
        const board=active();
        const layered=academy && mode==="page" && !board?.mirrorFailed;
        for(const item of boards.values()) item.mirror(item===board && layered);
        bottomTab.hidden=!layered;
        if(!layered) bottomTab.setAttribute("aria-expanded","false");
        interaction?.set(board,layered,passing,directClicks());
    }
    function rememberMode() {
        if(academy) void rpc("academy-board-mode",{mode:directClicks()?mode??null:null}).catch(()=>{});
    }
    function scheduleCheck() {
        // Native navigation may replace the visible step without changing its
        // URL. Rebind promptly after its handlers have run.
        if(!contextTimer && mode && academy) contextTimer=setTimeout(()=>{
            contextTimer=undefined;
            void check();
        },120);
    }
    function shortcut(next) {
        // Acknowledge an existing board immediately. Apply the normal default
        // mode asynchronously, without waiting for draft restoration.
        const opened=!!mode || !section.hidden || !!picking;
        if(opened && mode && next && mode!==next)
            open(next).catch(error=>message(error.message));
        return opened;
    }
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
    const bottomTab=edgeTab("bottom","展开绘图工具");
    bottomTab.hidden=true;
    section.append(bottomTab);
    const revealBottom=()=>active()?.edgePointer(true);
    bottomTab.addEventListener("pointerenter",event=>{if(!event.buttons && event.pointerType!=="touch") revealBottom();});
    bottomTab.addEventListener("pointermove",event=>{if(!event.buttons && event.pointerType!=="touch") revealBottom();});
    bottomTab.addEventListener("pointerleave",()=>active()?.edgePointer(false));
    bottomTab.addEventListener("click",revealBottom);
    const strip=toolStrip(commands);
    const tools=node("header",commands);
    const tool=(text,icon,run,title=text)=>{
        const button=action(tools,text,run,title);
        toolIcon(button,icon);
        return button;
    };
    const paper=tool("分栏","browser",()=>open("paper"));
    const overlay=tool("批注","screen",()=>open("page"));
    function updateShortcutTitles() {
        paper.title=tr(shortcutMode==="paper"?"分栏白板 · Alt+W":"分栏白板");
        overlay.title=tr(shortcutMode==="page"?"全界面批注 · Alt+W":"全界面批注");
    }
    updateShortcutTitles();
    const pointer=tool("指针","position",()=>{permanent=!permanent;pass(permanent);},"操作网页，按住空格临时切换");
    const submit=tool(submitTools.submit[1],submitTools.submit[0],()=>actions.start("submit"),"提交 · 填入当前题目，使用原站判题");
    submit.classList.add("primary");
    submit.hidden=!academy;
    const formula=tool("识别","ocr",()=>actions.start("recognize"),"识别 · Ctrl+Shift+Enter");
    if(!academy) formula.classList.add("primary");
    const feedback=recognitionFeedback({header:tools,container:root,local:(zh,en)=>english()?en:zh,
        identity:async()=>{const state=await rpc("diagnostic-status");return {owner:state.account||"local",auto:state.enabled,consent:state.consent};},
        encrypt:record=>rpc("diagnostic-encrypt",{record}),
        upload:body=>rpc("diagnostic-upload",body),enqueue:body=>rpc("diagnostic-queue",body),report:message,
        source:"browser-extension",version:chrome.runtime.getManifest().version,
        reveal:()=>{if(mode) tray.near(true);}});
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
        capture,
        expression:()=>{strip.hide();result("",null);editor.focus();},
        language:pick, settings:()=>rpc("options"), export:exportInk,
    }});
    const {target}=actions;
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
    function returnToInk() {
        review.close();
        footer.hidden=true;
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
        calculate:async(source,places)=>{
            const result=await calculateWhiteboardResult(source,preferences.cas!==false,places,true);
            return {...result,latex:numericDisplay(result.text)?undefined:result.latex};
        },
        fill:(op,text)=>send(text,op)});
    const {editor}=review;
    const status=node("output",section);
    status.setAttribute("role","status");
    let clearStatus;
    function message(text,persistent=false){
        status.textContent=tr(text);
        if(text && section.hidden) {
            // A failed startup closes the pane. Keep its error accessible
            // on the existing launch control instead of hiding the reason.
            const button=dockButton||launch;
            button.title=tr("白板")+" · "+tr(text);
        }
        clearTimeout(clearStatus);
        if(text && !persistent) clearStatus=setTimeout(()=>{status.textContent="";},5500);
    }
    function result(text,op) {
        binding=op;
        footer.hidden=false;
        review.open(text,op,{canFill:!!op?.pinned});
        tray.near(true);
        tray.near(false);
    }
    function pass(value,focus=true) {
        passing=permanent || value;
        pointer.setAttribute("aria-pressed",String(passing));
        if(mode==="page") active()?.show(true,passing,focus);
        syncInteraction();
    }
    function selection(which,selected) {
        if(mode!==which) return;
        actions.update({canSubmit:academy,canCalculate:true});
        transfer.hidden=!selected;
        transfer.textContent=tr(which==="page"?"复制到白板":"复制到页面");
        transfer.title=transfer.textContent;toolIcon(transfer,"copy");
        formula.title=tr("识别 · Ctrl+Shift+Enter");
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
        pins.pin({...card,typeset,fill:card.identity&&!card.review?()=>fill():undefined,fillPart:card.identity&&!card.review&&!card.choice?fill:undefined,insert:()=>active().call("insert",card.text).catch(error=>message(error.message)),edit:()=>{
            const board=active();
            if(card.identity && board && from===page) {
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
        if(!op?.pinned || op.page!==page || op.mode!==mode || await active().call("revision")!==op.revision || op!==binding)
            throw Error("笔迹或页面已变化，请重新识别");
        const editedChoice=op.pinned.choice && text!==op.pinned.text?text:undefined;
        const pending=await pinnedAnswers(page,op.pinned,target.value,undefined,editedChoice);
        if(binding!==op || page!==op.page || op.mode!==mode || await active().call("revision")!==op.revision) return;
        if(text===op.pinned.text || editedChoice!==undefined) text=pending.text;
        const count=await writeAnswers(pending,text,preferences.overwriteWebAnswers,english());
        if(binding!==op) return;
        binding=undefined;
        message(english()?`Filled and verified ${count} fields. Review on the site.`:"已填入并回读 "+count+" 项。请核对后使用原站判题");
        return true;
    }
    let recognition;
    async function capture(request) {
        if(busy || !mode) return;
        const board=active(), now=++operation;
        const attempt=new AbortController();
        recognition=attempt;
        busy=true;
        message("");
        returnToInk();
        try {
            const statementContext=academy && mode==="page" && request.intent==="submit"
                ?rpc("statement-layout",{page}).catch(()=>null):null;
            const [snapshot,statementLayout]=await Promise.all([board.call("snapshot",{transparent:true}),statementContext]);
            // Only prepare local resources. No image or provider call until confirmation.
            void board.call("prepareTypeset").catch(()=>{});
            const prepareFormat=format=>{
                if(format?.startsWith("calculator")) void warmWhiteboardCalculator().catch(()=>{});
            };
            const format=request.format || preferences.outputFormat;
            prepareFormat(format);
            const valid=async()=>now===operation && board===active() && snapshot.revision===await board.call("revision") && now===operation;
            await recognizeCapture({...request,container:root,snapshot,preferences,save:setPreferences,feedback,
                english:english(),target,signal:attempt.signal,valid,pin,close,prepareFormat,report:text=>message(text,true),
                frame:board.iframe,layer:section,
                screenCapture:async (signal,local)=>{
                    try { return await rpc("capture"); }
                    catch(error) {
                        signal.throwIfAborted();
                        if(!/activeTab|all_urls|permission/i.test(error.message)) throw error;
                        return captureTab(signal,local);
                    }
                },
                read:(image,trace)=>{
                    const frame=board.iframe.getBoundingClientRect();
                    const box=snapshot.geometry;
                    const scale=image.screen?image.bitmapWidth/innerWidth:image.bitmapWidth/box.width;
                    const position=({x,y,width,height})=>({left:x+(image.screen?0:(frame.left+box.left)*scale),
                        top:y+(image.screen?0:(frame.top+box.top)*scale),width,height,scale});
                    return readInk({page,image:{...image,crop:position(image.rect),selection:position(image.selection),statementLayout,
                        statementAttempt:academy&&mode==="page"&&request.intent==="submit"},
                        mode,target:target.value,preferences,signal:attempt.signal,valid,trace,intent:request.intent});
                },
                fill:async card=>{
                    if(!card.identity) throw Error(tr("请检查原题答案"));
                    const op=await pinnedAnswers(page,card,target.value);
                    if(!await valid()) throw Error(tr("笔迹或页面已变化，请重新识别"));
                    const count=await writeAnswers(op,op.text,preferences.overwriteWebAnswers,english());
                    if(now===operation) message(english()?`Filled and verified ${count} fields. Review on the site.`:"已填入并回读 "+count+" 项。请核对后使用原站判题",true);
                    return true;
                }});
        } catch(error) {if(!attempt.signal.aborted) message(error.message,true);}
        finally {
            if(recognition===attempt) {
                recognition=undefined;
                busy=false;
                if(now===operation && board===active()) board.iframe.focus({preventScroll:true});
                interaction?.schedule();
            }
        }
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
    function edgeMove(y) {
        if(mode!=="page") return;
        tray.near(y<=32,true);
        active()?.edgePointer(y>=innerHeight-32);
    }
    window.addEventListener("pointermove",event=>{
        if(event.buttons || event.pointerType==="touch" || event.composedPath().includes(host)) return;
        edgeMove(event.clientY);
    },{signal,passive:true});
    function close(preserveMode=false) {
        recognition?.abort();
        message("");
        strip.hide();
        tray.hide();
        section.inert=false;
        generation++;operation++;binding=undefined;review.close();
        for(const board of boards.values()) {
            board.show(false);
            board.call("cancelPlace").catch(()=>{});
        }
        mode=undefined;views.show(null);
        waitingForQuestion=false;boundRoot=undefined;
        syncInteraction();
        if(!preserveMode) rememberMode();
        section.hidden=true;dockState(false);
        clearInterval(tracking);
        clearTimeout(contextTimer);contextTimer=undefined;
    }
    async function open(next,linking=false) {
        if(!validLanguage(language) && !await pick()) return;
        if(mode===next && !section.hidden && !linking) {active()?.show(true,false);permanent=false;pass(false);return;}
        recognition?.abort();
        message("");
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
        void feedback.refresh().catch(()=>{});
        review.reset();
        if(!boards.has(next)) boards.set(next,createEditor(next,area,host,{
            message,pass,language:()=>language,close:escape,selection,topEdge:tray.near,recognize:()=>actions.start("recognize"),
            toolBounds:(board,rects,revealed)=>{
                interaction?.tools(board,rects);
                if(board===active()) bottomTab.setAttribute("aria-expanded",String(revealed));
            },
            edgeMove,
            mirrorFailed:()=>{syncInteraction();message(english()?"Page control interaction is temporarily unavailable. Ink is preserved; use Pointer to operate the page.":"网页控件直接点击暂不可用，批注已保留。可使用指针操作网页。",true);},
            shortcut:()=>getShortcutMode().then(next=>shortcut(next)).catch(error=>message(error.message)),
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
            mode=next;page=info.page;
            boundRoot=info.root?document.getElementById(info.root):undefined;
            waitingForQuestion=false;
            review.close();footer.hidden=true;binding=undefined;permanent=passing=false;
            for(const item of boards.values()) item.show(item===board,false);
            pointer.hidden=next!=="page";
            side.hidden=next==="page";lost.hidden=true;
            paper.setAttribute("aria-pressed",String(mode==="paper"));
            overlay.setAttribute("aria-pressed",String(mode==="page"));
            pointer.setAttribute("aria-pressed","false");
            selection(mode,board.selected);
            syncInteraction();
            rememberMode();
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
        if(generation===request && mode===next && !waitingForQuestion) {
            section.inert=false;
            board.iframe.focus({preventScroll:true});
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
                    close(true);
                    await open(previous);
                }
            } else if(mode && waitingForQuestion) {
                boundRoot=info.root?document.getElementById(info.root):undefined;
                waitingForQuestion=false;
                section.inert=false;
            }
        } catch(error) {message(error.message);}
        finally {checking=false;}
    }
    function position() {
        if(!raf && mode==="page") raf=requestAnimationFrame(()=>{raf=0;active()?.reposition();});
        interaction?.schedule();
    }
    const handle=node("div",section);
    handle.className="handle";handle.role="separator";handle.tabIndex=0;handle.title="拖动调整白板宽度";
    handle.onpointerdown=e=>handle.setPointerCapture(e.pointerId);
    handle.onpointermove=e=>{if(handle.hasPointerCapture(e.pointerId)) views.resize(e.clientX);};
    handle.onkeydown=e=>{
        if(e.key==="ArrowLeft" || e.key==="ArrowRight") views.resize(handle.getBoundingClientRect().left+(e.key==="ArrowLeft"?-24:24));
    };
    function questionChanged(records) {
        if(!boundRoot) return false;
        if(!boundRoot.isConnected || !boundRoot.getClientRects().length) return true;
        const current=boundRoot.closest("[id^='step-q']") || boundRoot;
        const otherVisible=element=>element!==current && !current.contains(element) && element.getClientRects().length>0;
        for(const record of records) {
            if(record.type==="attributes" && record.target.matches?.("[id^='step-q']") && otherVisible(record.target)) return true;
            for(const node of record.addedNodes) if(node instanceof Element) {
                if(node.matches("[id^='step-q']") && otherVisible(node)) return true;
                if([...node.querySelectorAll("[id^='step-q']")].some(otherVisible)) return true;
            }
        }
        return false;
    }
    const observer=new MutationObserver(records=>{
        const contentChanged=records.some(record=>record.type!=="attributes");
        if(academy && mode && questionChanged(records)) {
            // Replacing a question can hide the old anchored ink before the
            // new journal has loaded. Do not accept strokes in that interval.
            waitingForQuestion=true;
            section.inert=true;
            scheduleCheck();
        }
        views.refresh(records);
        interaction?.invalidate();
        position();
        if(contentChanged) scheduleCheck();
    });
    observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,
        attributeFilter:["hidden","class","style","disabled","aria-disabled","aria-expanded","aria-hidden","inert","open"]});
    const resize=new ResizeObserver(position);
    resize.observe(document.body);
    window.addEventListener("scroll",position,{capture:true,passive:true,signal});
    window.addEventListener("resize",()=>{views.show(mode);interaction?.invalidate();position();},{signal});
    document.addEventListener("fullscreenchange",()=>views.show(mode),{signal});
    document.addEventListener("visibilitychange",check,{signal});
    window.addEventListener("blur",()=>{if(passing && !permanent) pass(false,false);},{signal});
    window.addEventListener("keyup",e=>{if(e.code==="Space" && passing) pass(false);},{signal});
    window.addEventListener("keydown",e=>{
        // A page may receive the shortcut when the extension command has not
        // been assigned in an older browser profile.
        if(e.isTrusted && !e.isComposing && e.altKey && (!e.shiftKey || academy) &&
           !e.ctrlKey && !e.metaKey && e.code==="KeyW") {
            e.preventDefault();
            e.stopImmediatePropagation();
            if(!e.repeat) void (e.shiftKey?Promise.resolve("page"):getShortcutMode())
                .then(next=>e.shiftKey || !shortcut(next)?open(next):undefined).catch(error=>message(error.message));
            return;
        }
        if(!mode || e.isComposing || e.target.closest?.("input,textarea,select,[contenteditable=true]")) return;
        if(e.key==="Escape" && passing) {permanent=false;pass(false);}
    },{signal,capture:true});
    function listener(msg,_sender,reply) {
        if(msg?.board==="dispose") {dispose();reply(true);return;}
        if(msg?.board==="shortcut") {
            reply(!document.hidden && Number.isFinite(msg.until) && Date.now()<msg.until &&
                shortcut(["page","paper"].includes(msg.mode)?msg.mode:undefined));
            return;
        }
        if(msg?.board!=="open") return;
        open(msg.mode).then(()=>reply(true),error=>{message(error.message);reply(false);});
        return true;
    }
    const heartbeat=setInterval(()=>{if(!chrome.runtime?.id) dispose();},2000);
    function dispose() {
        feedback.dispose();
        if(detached) return;
        detached=true;
        recognition?.abort();
        clearInterval(heartbeat);clearInterval(tracking);
        clearTimeout(contextTimer);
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
    if(directClicks()) {
        void rpc("academy-board-mode").then(saved=>{
            if(!detached && !shortcut() && directClicks() && ["page","paper"].includes(saved))
                return open(saved);
        }).catch(error=>message(error.message));
    }
    return {open,dispose,shortcut,report:error=>message(error.message)};
}
