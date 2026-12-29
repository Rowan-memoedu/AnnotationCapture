export function layout(isAcademy,root,host) {
    const original=[];
    let left=false,expand=false,manual,view,headerSize,completion;
    const completionText=/(?:completed the (?:lesson|review|task)|has been halted due to poor performance)/;
    const set=(node,key,value)=>{
        if(!node) return;
        const {style}=node;
        const previous=style.getPropertyValue(key),priority=style.getPropertyPriority(key);
        style.setProperty(key,value,"important");
        const applied=style.getPropertyValue(key);
        original.push(()=>{
            if(style.getPropertyValue(key)===applied && style.getPropertyPriority(key)==="important")
                style.setProperty(key,previous,priority);
        });
    };
    function reset() {
        headerSize?.disconnect();
        host.removeAttribute("data-ma-column");
        host.removeAttribute("data-ma-narrow");
        host.removeAttribute("data-ma-diagnostic");
        host.removeAttribute("data-ma-completion");
        host.removeAttribute("data-generic-narrow");
        host.style.removeProperty("--ink-header");
        for(const restore of original.splice(0).reverse()) restore();
    }
    function mountAt(parent) {
        if(host.parentNode===parent) return;
        // Reparent without navigating the editor iframe or breaking its MessagePort.
        if(host.isConnected && parent.moveBefore) parent.moveBefore(host,null);
        else if(!host.isConnected) parent.append(host);
    }
    function show(mode) {
        // Reflow can move an active question by many screens. Keep the same
        // question on the native scroll surface, even across a mode change.
        const narrow=isAcademy && (host.hasAttribute("data-ma-narrow") ||
            (mode==="paper" && document.documentElement.clientWidth<760));
        const top=node=>node.getBoundingClientRect().top;
        const anchor=narrow && Array.from(document.querySelectorAll(
            "#wrap .questionWidget,#wrap .exampleQuestion,#wrap .stepContent"
        )).find(node=>top(node)<innerHeight && node.getBoundingClientRect().bottom>56);
        const y=anchor && top(anchor);
        arrange(mode);
        if(anchor?.isConnected) {
            const limit=host.hasAttribute("data-ma-narrow") ? innerHeight*.54-96 : innerHeight;
            const delta=top(anchor)-Math.min(y,Math.max(56,limit));
            if(Math.abs(delta)>1) window.scrollBy({top:delta,behavior:"instant"});
        }
    }
    function finalScreen() {
        if(!isAcademy) return null;
        const screen=document.getElementById("finalScreen");
        const visible=node=>node?.getClientRects().length && getComputedStyle(node).visibility!=="hidden";
        if(visible(screen)) return screen;
        const body=document.body;
        if(!body || !completionText.test(body.textContent)) return null;
        // Recent site bundles assign generated IDs to completion elements.
        // The native summary, title and Continue/Done action identify their
        // smallest common container even when the steps frame is hidden.
        const heading=/^(?:Congratulations! You've completed the (?:lesson|review|task)\.|(?:This lesson|The review|This task) has been halted due to poor performance(?: and has been assigned a penalty)?\.)$/;
        const roots=new Set();
        const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
        for(let text=walker.nextNode();text;text=walker.nextNode()) {
            if(!heading.test(text.textContent.replace(/\s+/g," ").trim()) || !visible(text.parentElement)) continue;
            for(let node=text.parentElement;node && node!==body;node=node.parentElement) {
                if(!/(?:You've been awarded|No XP were awarded\.|assigned a penalty|has been halted due to poor performance)/.test(node.textContent)) continue;
                const native=[...node.querySelectorAll("button,a[href],[role=button],input[type=button],div,span")].find(control=>
                    /^(Continue|Done)$/i.test((control.matches("input")?control.value:control.textContent).trim()) &&
                    visible(control) && (control.matches("button,a[href],[role=button],input[type=button]") || getComputedStyle(control).cursor==="pointer"));
                if(native) {roots.add(node);break;}
            }
        }
        return roots.size===1?[...roots][0]:null;
    }
    function refresh(records) {
        if(view!=="paper" || !isAcademy) return;
        const named=document.getElementById("finalScreen");
        if(records && !records.some(({type,target})=>type!=="attributes" ||
            !host.contains(target) && ((completion && target.contains(completion)) ||
                (named && target.contains(named)) || completionText.test(target.textContent)))) return;
        if(completion!==finalScreen()) show(view);
    }
    function arrange(mode) {
        reset();
        view=mode;
        completion=finalScreen();
        root.classList.toggle("left",left);
        root.classList.toggle("pageMode",mode==="page");
        const mount=document.fullscreenElement || document.documentElement;
        const diagnostic=isAcademy && /^\/tasks\/\d+\/diagnostics\/\d+\/?$/.test(location.pathname);
        const wrap=isAcademy && document.querySelector("#wrap");
        const content=wrap && (wrap.querySelector("#content") || wrap.querySelector(":scope > #stepsFrame"));
        const embedded=mode==="paper" && !diagnostic && !completion && content && content.getClientRects().length && content.parentElement===wrap && mount.contains(wrap) &&
            typeof wrap.moveBefore==="function" && document.documentElement.clientWidth>=760;
        mountAt(embedded?wrap:mount);
        if(mode!=="paper") return;
        const w=document.documentElement.clientWidth;
        const max=Math.max(280,w-(isAcademy?Math.min(776,w*.67):220));
        const width=Math.min(w,Math.floor(max),Math.max(300,Math.round(manual || w*(isAcademy ? .39 : .34))));
        root.style.setProperty("--width",width+"px");
        if(completion) {
            arrangeCompletion(completion,w,width);
            return;
        }
        if(diagnostic) {
            arrangeDiagnostic(w,width);
            return;
        }
        if(!isAcademy) {
            arrangeGeneric(w,width);
            return;
        }
        if(!content) return;
        const available=w<760?w:w-width;
        const header=wrap.querySelector(":scope > #header") || document.getElementById("progressBar")?.closest("header");
        const fixed=header && getComputedStyle(header).position==="fixed";
        // The learning dashboard draws two overlapping, fixed navigation
        // layers with generated IDs. Measure their bottom edge, not their sum.
        const banners=[...new Set([.25,.5,.9].flatMap(x=>document.elementsFromPoint(w*x,16)))]
            .filter(el=>{
                if(el===host || getComputedStyle(el).position!=="fixed") return false;
                const rect=el.getBoundingClientRect();
                return rect.width>=w/2 && rect.top<=16 && rect.bottom<innerHeight/3;
            });
        const measure=()=>host.style.setProperty("--ink-header",Math.ceil(Math.max(
            header?.getBoundingClientRect().height||0,...banners.map(el=>el.getBoundingClientRect().bottom)
        ))+"px");
        if(header || banners.length) {
            measure();
            headerSize=new ResizeObserver(measure);
            for(const el of new Set([header,...banners])) if(el) headerSize.observe(el);
        }
        // Each page owns its columns. In a lesson they sit directly under
        // #content. On the dashboard both the task list and sidebar live
        // inside ONE child of #content. Only fold a verified sibling of work.
        const work=".questionWidget,.exampleQuestion,[id^='step-'],[id^='task-'],#taskAnswersFrame";
        const ownsWork=el=>el.matches(work) || el.querySelector(work);
        const sidebar=content.querySelector(".sidebarFrame #topicName, .sidebarFrame #courseName");
        let directory=sidebar?.closest(".sidebarFrame")?.parentElement;
        while(directory && directory!==content && !ownsWork(directory)) {
            const row=directory.parentElement;
            const main=Array.from(row.children).filter(el=>el!==directory && ownsWork(el));
            if(main.length) {
                if(row!==content) {
                    set(row,"max-width","100%");
                    set(row,"box-sizing","border-box");
                }
                if(!expand && available<wrap.scrollWidth) {
                    set(directory,"display","none");
                    for(const block of main) {
                        set(block,"margin-left","0px");
                        set(block,"max-width","100%");
                        set(block,"box-sizing","border-box");
                    }
                }
                break;
            }
            directory=row;
        }
        if(!expand && available<wrap.scrollWidth) {
            for(const menu of content.querySelectorAll("#lessonMenu,#topicMenu,#stepsMenu,#tableOfContents,#lessonNavigation,#lessonOutline,#stepList,#topicNavigation,.lessonMenu,.tableOfContents,.topicMenu")) {
                if(!ownsWork(menu)) set(menu,"display","none");
            }
        }
        if(w<760) {
            host.setAttribute("data-ma-narrow","");
            // Reserve space after the last exercise for the fixed bottom
            // canvas. A nested scroll container would jump to its own top.
            set(document.documentElement,"scroll-padding-bottom","46dvh");
            set(document.body,"padding-bottom","calc(46dvh + "+getComputedStyle(document.body).paddingBottom+")");
            set(document.body,"min-width","0px");
            set(wrap,"width","100%");
            set(wrap,"margin-inline","0");
            for(const block of [wrap,content,...content.querySelectorAll(
                ":scope > :has(.questionWidget),.questionWidget,.exampleQuestion,.stepContent,.lessonContent,#lessonFrame,#topicFrame"
            )]) {
                set(block,"min-width","0px");
                set(block,"max-width","100%");
                set(block,"box-sizing","border-box");
            }
            for(const block of content.querySelectorAll(".questionWidget,.exampleQuestion")) {
                if(block.scrollWidth>block.clientWidth+1) set(block,"overflow-x","auto");
            }
            return;
        }
        if(embedded) {
            // Keep the site's real progress controls above both columns. Only the
            // reading column narrows. No cloned task state or nested page scroller.
            host.setAttribute("data-ma-column",header && !fixed?"flow":"fixed");
            set(wrap,"display","grid");
            set(wrap,"box-sizing","border-box");
            set(wrap,"width","100%");
            set(wrap,"max-width","100%");
            set(wrap,"min-width","0px");
            set(wrap,"padding-right","0px");
            set(wrap,"grid-template-columns","minmax(0, 1fr) "+width+"px");
            set(wrap,"column-gap","18px");
            if(header) {
                set(header,"grid-column","1 / -1");
                set(header,"width","100%");
                set(header,"box-sizing","border-box");
                if(fixed) set(header,"left","0px");
            }
            set(content,"grid-column","1");
            set(content,"grid-row",header && !fixed?"2":"1");
            set(content,"max-width","100%");
            set(content,"min-width","0px");
            set(content,"box-sizing","border-box");
            for(const block of content.querySelectorAll(":scope > :has(.questionWidget),.lessonContent,#lessonContent,#lessonFrame,#topicFrame,.questionWidget,.stepContent")) {
                set(block,"max-width","100%");
                set(block,"box-sizing","border-box");
            }
            return;
        }
        const margin = Math.max(0,Math.floor((available-wrap.getBoundingClientRect().width)/2));
        set(wrap,"margin-left",margin+"px");
        set(wrap,"margin-right","0px");
        set(wrap,"max-width",available+"px");
        set(content,"max-width",Math.max(320,available-40)+"px");
        for(const block of content.querySelectorAll(".lessonContent,#lessonContent,#lessonFrame,#topicFrame,.questionWidget,.stepContent"))
            set(block,"max-width",Math.max(320,available-48)+"px");
    }
    function arrangeCompletion(screen,w,width) {
        const narrow=w<760,available=narrow?w:w-width;
        host.setAttribute("data-ma-completion","");
        if(narrow) {
            host.setAttribute("data-ma-narrow","");
            set(document.body,"padding-bottom","calc(46dvh + "+getComputedStyle(document.body).paddingBottom+")");
            set(document.documentElement,"scroll-padding-bottom","46dvh");
        }
        set(document.body,"min-width","0px");
        // The result is sometimes a sibling of the normal steps rather than
        // their child. Fit the actual result and its containing blocks, even
        // when #content is hidden. Keep the original elements and handlers.
        for(let block=screen;block && block!==document.body && block!==document.documentElement;block=block.parentElement) {
            const positioned=block.parentElement===document.body;
            set(block,"box-sizing","border-box");
            set(block,"min-width","0px");
            set(block,"max-width",positioned?available+"px":"100%");
            set(block,"margin-inline",positioned?"0px":"auto");
            if(positioned) {
                set(block,"width",available+"px");
                if(["fixed","absolute"].includes(getComputedStyle(block).position)) {
                    set(block,"left","0px");
                    set(block,"right","auto");
                }
            }
        }
        set(screen,"width","100%");
        if(["fixed","absolute"].includes(getComputedStyle(screen).position)) {
            const top=screen.offsetTop;
            set(screen,"left","0px");
            set(screen,"right","auto");
            if(narrow) {
                set(screen,"position","relative");
                set(screen,"top","auto");
                set(screen,"margin-top",Math.max(0,top)+"px");
            }
        }
        set(screen,"padding-inline","min(24px, 3vw)");
        set(screen,"white-space","normal");
        for(const block of screen.querySelectorAll(":scope > *,#finalScreen-buttonBar,h1,h2,p")) {
            set(block,"box-sizing","border-box");
            set(block,"max-width","100%");
            set(block,"min-width","0px");
            set(block,"white-space","normal");
            set(block,"overflow-wrap","anywhere");
        }
        const buttons=screen.querySelector("#finalScreen-buttonBar");
        if(buttons) {
            set(buttons,"display","flex");
            set(buttons,"flex-wrap","wrap");
            set(buttons,"gap","8px");
            for(const button of buttons.children) set(button,"max-width","100%");
        }
        const header=document.getElementById("progressBar")?.closest("#header,header");
        if(header?.getClientRects().length && getComputedStyle(header).position==="fixed")
            host.style.setProperty("--ink-header",Math.ceil(header.getBoundingClientRect().bottom)+"px");
    }
    function arrangeGeneric(w,width) {
        const html=document.documentElement, body=document.body;
        // Keep the page in its own DOM. Fixed app shells, headers and media
        // often use viewport units instead of the body's containing block.
        const fixed=Array.from(body.querySelectorAll(":scope > *, :scope > * > *, :scope > * > * > *"))
            .filter(node=>node!==host && getComputedStyle(node).position==="fixed")
            .filter(node=>{
                const rect=node.getBoundingClientRect();
                return rect.left<=2 && rect.right>=w-2;
            });
        if(w<760) {
            host.setAttribute("data-generic-narrow","");
            set(html,"scroll-padding-bottom","46dvh");
            set(body,"padding-bottom","calc(46dvh + "+getComputedStyle(body).paddingBottom+")");
            for(const node of fixed) {
                const rect=node.getBoundingClientRect();
                if(rect.top<2 && rect.bottom>=innerHeight-2) set(node,"max-height","54dvh");
            }
            return;
        }
        const available=w-width;
        set(html,"max-width",available+"px");
        set(html,"margin-inline-start",left?width+"px":"0px");
        set(html,"margin-inline-end",left?"0px":width+"px");
        set(body,"max-width","100%");
        for(const node of fixed) {
            set(node,"box-sizing","border-box");
            set(node,"width",available+"px");
            set(node,"max-width",available+"px");
            set(node,"left",left?width+"px":"0px");
            set(node,"right","auto");
        }
    }
    function arrangeDiagnostic(w,width) {
        // Diagnostics are a separate native activity layer above the hidden
        // course shell. Identify it by its actual visible question and progress.
        const progress=document.getElementById("progressBarFrame");
        const questions=[...document.querySelectorAll(".questionWidget")].filter(el=>el.getClientRects().length);
        if(!progress?.getClientRects().length || questions.length!==1) return;
        const question=questions[0];
        let layer=question;
        while(layer.parentElement && layer.parentElement!==document.body) layer=layer.parentElement;
        if(layer.parentElement!==document.body || !layer.contains(progress)) return;
        const exit=layer.querySelector("#exitButton");
        const available=w<760?w:w-width;
        host.setAttribute("data-ma-diagnostic","");
        set(layer,"width",available+"px");
        set(layer,"max-width",available+"px");
        for(let block=question;block!==layer;block=block.parentElement) {
            set(block,"max-width",Math.max(0,available-16)+"px");
            set(block,"min-width","0px");
            set(block,"box-sizing","border-box");
        }
        // Extend the native progress frame visually while keeping its full
        // vertical space in the table's normal flow. Giving this element a
        // fixed position removes the site's own spacing above the question.
        if(exit) {
            set(exit,"position","fixed");
            set(exit,"left","auto");
            set(exit,"right","0px");
        }
        if(w<760) {
            host.setAttribute("data-ma-narrow","");
            set(layer,"height","54dvh");
            set(layer,"overflow-y","auto");
            set(progress,"position","sticky");
            set(progress,"top","0px");
        }
        const progressBox=progress.getBoundingClientRect();
        if(progressBox.width>0) {
            set(progress,"transform-origin","left center");
            set(progress,"translate",(16-progressBox.left)+"px 0px");
            set(progress,"scale",Math.max(0,(w-72)/progressBox.width)+" 1");
        }
        const header=Math.max(60,Math.ceil(progress.getBoundingClientRect().bottom+6),Math.ceil(exit?.getBoundingClientRect().bottom||0));
        host.style.setProperty("--ink-header",header+"px");
        if(question.scrollWidth>question.clientWidth+1) set(question,"overflow-x","auto");
    }
    return {show,reset,refresh,resize:x=>{manual=left?x:innerWidth-x;show(view);},
        toggle:()=>{if(isAcademy) expand=!expand;else left=!left;show(view);return isAcademy?expand:left;}};
}
