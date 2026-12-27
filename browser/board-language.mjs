// Interface language is local to this browser. It never changes course language,
// the transcription prompt, or any ink, formula or learner answer.
export const validLanguage = value => value === "en" || value === "zh-CN";
export function chooseBoardLanguage(parent, current) {
    const modal=document.createElement("dialog");
    modal.className="inkLanguage";
    modal.setAttribute("aria-label","白板语言 · Whiteboard language");
    const title=document.createElement("h2");
    title.textContent="白板语言";
    const sub=document.createElement("p");
    sub.textContent="Whiteboard language";
    modal.append(title,sub);
    return new Promise(resolve=>{
        for (const [code,label] of [["zh-CN","简体中文"],["en","English"]]) {
            const button=document.createElement("button");
            button.type="button";
            button.lang=code;
            button.setAttribute("aria-pressed",String(code===current));
            button.textContent=label;
            button.addEventListener("click",e=>{if(e.isTrusted) modal.close(code);});
            modal.append(button);
        }
        modal.addEventListener("close",()=>{
            modal.remove();
            resolve(validLanguage(modal.returnValue)?modal.returnValue:null);
        },{once:true});
        parent.append(modal);
        modal.showModal();
    });
}

// Apply only to interface labels. Never rewrite learner input, answers or
// the contents of an OCR preview. The reverse table supports live switching.
export function interfaceLabels(pairs={}) {
    const reverse=new Map(Object.entries(pairs).map(([a,b])=>[b,a]));
    function text(value,english) {
        if(!value) return value;
        return english ? Object.hasOwn(pairs,value)?pairs[value]:value : reverse.get(value) || value;
    }
    function local(zh,en,english) {
        pairs[zh]=en;
        reverse.set(en,zh);
        return english ? en : zh;
    }
    function apply(root,english) {
        for(const el of root.querySelectorAll("button,option,select,label,textarea,input,summary,h1,h2,a,strong,iframe,section[aria-label],.inkEdgeTab")) {
            if(el.closest(".inkResults,.inkLanguage")) continue;
            for(const attr of ["aria-label","title","placeholder"]) {
                const before=el.getAttribute(attr), after=text(before,english);
                if(before!==after) el.setAttribute(attr,after);
            }
            for(const child of el.childNodes) {
                if(child.nodeType!==Node.TEXT_NODE) continue;
                const before=child.data.trim(), after=text(before,english);
                if(before!==after) child.data=child.data.replace(before,after);
            }
        }
    }
    return {text,local,apply};
}
