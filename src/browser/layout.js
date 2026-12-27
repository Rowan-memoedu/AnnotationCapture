export function layout(isAcademy,root,host) {
    const original=[];
    let left=false,expand=false,manual,view;
    const set=(node,key,value)=>{
        if(!node) return;
        const {style}=node;
        const previous=style.getPropertyValue(key),priority=style.getPropertyPriority(key);
        style.setProperty(key,value,"important");
        original.push(()=>{
            if(style.getPropertyValue(key)===value && style.getPropertyPriority(key)==="important")
                style.setProperty(key,previous,priority);
        });
    };
    function reset() {
        for(const restore of original.splice(0).reverse()) restore();
    }
    function show(mode) {
        reset();
        view=mode;
        root.classList.toggle("left",left);
        root.classList.toggle("pageMode",mode==="page");
        const mount=document.fullscreenElement || document.documentElement;
        if(host.parentNode!==mount) mount.append(host);
        if(mode!=="paper") return;
        const w=document.documentElement.clientWidth;
        const max=Math.max(280,w-(isAcademy?580:220));
        const width=Math.min(w,max,Math.max(300,Math.round(manual || w*.30)));
        root.style.setProperty("--width",width+"px");
        if(!isAcademy) return;
        const wrap=document.querySelector("#wrap");
        // Reviews center their question directly inside #wrap > #stepsFrame.
        // Lessons have a separate #content with a navigation column.
        const content=wrap?.querySelector("#content") || wrap?.querySelector(":scope > #stepsFrame");
        if(!content || w<900) return;
        const available=w-width-12;
        // MA's generated column IDs vary between topics. Match the column by
        // ownership of the topic navigation, never by width or generated ID.
        const directory=Array.from(content.children).find(column=>
            column.querySelector(".sidebarFrame #topicName, .sidebarFrame #courseName") &&
            !column.querySelector(".questionWidget,.exampleQuestion,[id^='step-']"));
        const reading=Array.from(content.children).find(column=>column!==directory &&
            column.matches(":has(.exampleQuestion),:has(.questionWidget),:has([id^='step-'])"));
        if(!expand && available < wrap.scrollWidth) {
            if(directory) {
                set(directory,"display","none");
                if(reading) {
                    set(reading,"margin-left","0px");
                    set(reading,"width","100%");
                    set(reading,"max-width","100%");
                }
            }
            for(const menu of content.querySelectorAll("#lessonMenu,#topicMenu,#stepsMenu,#tableOfContents,#lessonNavigation,#lessonOutline,#stepList,#topicNavigation,.lessonMenu,.tableOfContents,.topicMenu")) {
                if(!menu.querySelector(".questionWidget")) set(menu,"display","none");
            }
        }
        const margin = Math.max(0,Math.floor((available-wrap.getBoundingClientRect().width)/2));
        set(wrap,"margin-left",margin+"px");
        set(wrap,"margin-right","0px");
        set(wrap,"max-width",available+"px");
        set(content,"max-width",Math.max(320,available-40)+"px");
        for(const block of content.querySelectorAll(".lessonContent,#lessonContent,#lessonFrame,#topicFrame,.questionWidget,.stepContent"))
            set(block,"max-width",Math.max(320,available-48)+"px");
    }
    return {show,reset,resize:x=>{manual=left?x:innerWidth-x;show(view);},
        toggle:()=>{if(isAcademy) expand=!expand;else left=!left;show(view);return isAcademy?expand:left;}};
}
