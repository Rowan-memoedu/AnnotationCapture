import {selectedRect} from "../../lib/annotation";
import {captureTab, pagePreview} from "./capture-page";
import {decimalPlaces,recognitionFormats} from "./tool-strip";

export async function asPng(blob) {
    if(typeof blob==="string") return blob;
    return new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=()=>reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

async function decode(source) {
    const image=new Image();
    if(typeof source==="string") {
        image.src=source;
        await image.decode();
        return image;
    }
    const url=URL.createObjectURL(source);
    try {
        image.src=url;
        await image.decode();
    } catch {
        // Some host pages disallow blob URLs in their content security policy.
        image.src=await asPng(source);
        await image.decode();
    } finally {URL.revokeObjectURL(url);}
    return image;
}

// As in desktop selectFormula, gestures are mapped to the original bitmap.
// Neither preview scaling nor the selection outline changes the OCR image.
async function crop(image,rect,screen,local,page) {
    const {x,y,width,height}=rect;
    // Apply the website's four-megapixel and base64 limits to the selected
    // pixels only. Preserve original coordinates for multi-field targeting.
    const canvas=document.createElement("canvas");
    let ratio=Math.min(1,Math.sqrt(4_000_000/(width*height)));
    for(let attempt=0;attempt<6;attempt++) {
        canvas.width=Math.max(1,Math.floor(width*ratio));
        canvas.height=Math.max(1,Math.floor(height*ratio));
        const ctx=canvas.getContext("2d");
        ctx.fillStyle="white";
        ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.scale(canvas.width/width,canvas.height/height);
        if(screen) page.draw(ctx,screen,x,y);
        else {
            ctx.drawImage(image,-x,-y);
            const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data;
            let i=0;
            while(i<rgba.length && rgba[i]>248 && rgba[i+1]>248 && rgba[i+2]>248) i+=4;
            if(i===rgba.length) throw Error(local("选区没有批注笔迹，请重新框选","No ink here. Select your writing."));
        }
        const png=await new Promise(resolve=>canvas.toBlob(resolve));
        if(!png) throw Error(local("无法读取选区","Could not capture this area"));
        if(png.size<=3_000_000) return png;
        ratio*=Math.min(.85,Math.sqrt(2_900_000/png.size));
    }
    throw Error(local("请缩小选区","Select a smaller area"));
}

export async function captureRecognition({container,layer=container,frame,signal,snapshot,scope,format,intent,preferences,save,
    target,english,screenCapture,canCalculate=true,canCas=canCalculate}) {
    const local=(zh,en)=>english?en:zh;
    const full=scope==="full";
    const title=full?local("全屏识别","Full-screen recognition"):local("区域识别","Region recognition");
    const ink=await decode(snapshot.png);
    signal.throwIfAborted();
    const dialog=document.createElement("dialog");
    dialog.className="inkCapture";
    dialog.dataset.scope=scope;
    dialog.setAttribute("aria-label",title);
    dialog.lang=english?"en":"zh-CN";
    function add(parent,tag,text) {
        const el=document.createElement(tag);
        if(text) el.textContent=text;
        parent.append(el);
        return el;
    }
    const top=add(dialog,"div");
    top.className="inkCaptureBar";
    add(top,"strong",title);
    const select=recognitionFormats(top,{preferences,save,english,canCalculate,canCas,initial:format});
    const precision=add(top,"label",local("小数位数","Decimal places"));
    const places=add(precision,"input");
    places.type="number"; places.min="0"; places.max="14"; places.required=true;
    places.value=String(decimalPlaces(preferences));
    let digits=Number(places.value);
    const update=()=>{precision.hidden=select.value!=="calculatorDecimal";};
    select.addEventListener("change",update);
    update();
    if(target?.length>2) top.append(target);
    const back=add(top,"button",local("返回批注","Back to annotation"));
    back.type="button";
    const viewport=add(dialog,"div");
    viewport.className="inkCaptureViewport";
    const surface=add(viewport,"div");
    surface.className="inkCrop";
    const rect=add(surface,"i");
    rect.hidden=true;
    const bottom=add(dialog,"div");
    bottom.className="inkCaptureBar";
    const hint=add(bottom,"output");
    hint.setAttribute("role","status");
    const instruction=full?local("确认后识别整张白板","Confirm to read the whole board"):
        local("拖动框选，松开后识别","Drag to select, release to recognize");
    const report=(text=instruction)=>{hint.textContent=text;hint.classList.toggle("ac-error",text!==instruction);};
    report();
    const exit=add(add(top,"label"),"input");
    exit.type="checkbox";
    exit.checked=!!preferences.exitAfterRecognition;
    exit.after(local("识别后自动退出","Exit after recognition"));
    const visibility=add(bottom,"button");
    const inclusion=add(bottom,"button");
    visibility.type=inclusion.type="button";
    visibility.dataset.captureToggle="show";
    inclusion.dataset.captureToggle="include";
    const start=full?add(bottom,"button",intent==="submit"?local("提交","Submit"):local("识别","Recognize")):null;
    if(start) {start.type="button";start.className="primary";}
    const capture=new AbortController();
    let page,origin,screen,working=false,visible=true;
    function reset() { origin=undefined;rect.hidden=true; }
    ink.alt=local("当前白板","Current board");
    ink.draggable=false;
    surface.prepend(ink);
    function preview(show,background) {
        visible=show;
        // Dropping the page also drops authorization to include it. Showing
        // the page again never reactivates OCR on its contents.
        screen=show?background:undefined;
        visibility.textContent=visible?local("忽略网页","Hide page"):local("显示网页","Show page");
        inclusion.hidden=!visible;
        inclusion.textContent=screen?local("只识别笔迹","Ink only"):local("网页纳入识别","Include page in recognition");
        dialog.toggleAttribute("data-live",visible && !screen);
        page.show(visible,screen);
        reset();
        report();
    }
    const previous=container.getRootNode().activeElement;
    let cancel;
    try {
        container.append(dialog);
        dialog.showModal();
        page=pagePreview({viewport,surface,ink,layer,frame,snapshot});
        preview(true);
        select.focus({preventScroll:true});
        return await new Promise(resolve=>{
            cancel=()=>resolve(null);
            signal.addEventListener("abort",cancel,{once:true});
            dialog.oncancel=e=>{e.preventDefault();cancel();};
            back.onclick=cancel;
            const saves=new Set();
            function persist(input,patch,restore) {
                input.disabled=true;
                const task=Promise.resolve().then(()=>save(patch)).catch(error=>{
                    restore();report(error.message);return false;
                }).finally(()=>{input.disabled=false;saves.delete(task);});
                saves.add(task);
            }
            exit.onchange=()=>persist(exit,{exitAfterRecognition:exit.checked},()=>{exit.checked=!exit.checked;});
            places.onchange=()=>{
                if(!places.validity.valid) {
                    places.value=String(digits);
                    return report(local("小数位数应在 0–14 之间","Choose 0–14 decimal places"));
                }
                const before=digits;
                digits=places.valueAsNumber;
                persist(places,{calculatorDecimalPlaces:digits},()=>{digits=before;places.value=String(before);});
            };
            visibility.onclick=()=>{ if(!working) preview(!visible); };
            inclusion.onclick=async()=>{
                if(working || !visible) return;
                if(screen) return preview(true);
                working=true;
                visibility.disabled=inclusion.disabled=true;
                if(start) start.disabled=true;
                dialog.classList.add("inkCapturing");
                page.show(false);
                try {
                    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                    capture.signal.throwIfAborted();
                    const png=screenCapture?await screenCapture(capture.signal,local):await captureTab(capture.signal,local);
                    const background=await decode(png);
                    if(!capture.signal.aborted && dialog.open) preview(true,background);
                } catch(error) {
                    if(dialog.open) {
                        preview(true);
                        report(error.message);
                    }
                } finally {
                    dialog.classList.remove("inkCapturing");
                    working=false;
                    visibility.disabled=inclusion.disabled=false;
                    if(start) start.disabled=false;
                }
            };
            async function finish(bounds) {
                if(working || !dialog.open) return;
                places.blur();
                working=true;
                dialog.setAttribute("aria-busy","true");
                const request={format:select.value,decimalPlaces:digits,exit:exit.checked};
                try {
                    if((await Promise.all(saves)).includes(false)) return;
                    const png=await crop(ink,bounds,screen,local,page);
                    if(!signal.aborted && dialog.open) resolve({...request,png,rect:bounds,screen:!!screen,bitmapWidth:(screen||ink).naturalWidth});
                } catch(error) {report(error.message);}
                finally {working=false;dialog.removeAttribute("aria-busy");reset();}
            }
            const whole=()=>finish({x:0,y:0,width:(screen||ink).naturalWidth,height:(screen||ink).naturalHeight});
            if(start) start.onclick=whole;
            dialog.onkeydown=e=>{
                if(e.isComposing) return;
                if(e.key==="Escape") {e.preventDefault();e.stopPropagation();cancel();}
                else if(full && e.key==="Enter" && e.target===dialog) {e.preventDefault();void whole();}
            };
            if(full) return;
            function point(e) {
                const source=screen||ink;
                const box=source.getBoundingClientRect();
                return {x:(e.clientX-box.left)*source.naturalWidth/box.width,
                    y:(e.clientY-box.top)*source.naturalHeight/box.height};
            }
            const bounds=e=>selectedRect(origin,point(e),(screen||ink).naturalWidth,(screen||ink).naturalHeight);
            surface.onpointerdown=e=>{
                if(working || origin || e.button!==0 || !e.isPrimary) return;
                origin={...point(e),id:e.pointerId,left:e.clientX,top:e.clientY};
                surface.setPointerCapture(e.pointerId);
                report();
            };
            surface.onpointermove=e=>{
                if(e.pointerId!==origin?.id) return;
                const box=surface.getBoundingClientRect();
                rect.hidden=false;
                Object.assign(rect.style,{
                    left:Math.min(origin.left,e.clientX)-box.left+"px",top:Math.min(origin.top,e.clientY)-box.top+"px",
                    width:Math.abs(e.clientX-origin.left)+"px",height:Math.abs(e.clientY-origin.top)+"px",
                });
            };
            surface.onpointerup=e=>{
                if(e.pointerId!==origin?.id) return;
                const b=bounds(e);
                reset();
                if(b.width>=2 && b.height>=2) void finish(b);
                else if(!screen) report(local("选区没有批注笔迹，请重新框选","No ink here. Select your writing."));
            };
            surface.onpointercancel=surface.onlostpointercapture=e=>{if(e.pointerId===origin?.id) reset();};
        });
    } finally {
        signal.removeEventListener("abort",cancel);
        capture.abort();
        page?.dispose();
        dialog.close();
        dialog.remove();
        if(previous?.isConnected) previous.focus({preventScroll:true});
    }
}

// Intention is never passed to OCR. Only a validated, complete card can
// opt into the additional write, without a second recognition or grading.
export async function recognizeCapture({read,valid,pin,fill,close,report,...options}) {
    const {english,signal}=options;
    const current=async()=>{
        if(signal.aborted) return false;
        if(!await valid()) throw Error(english?"The ink or page changed. Recognize again.":"笔迹或页面已变化，请重新识别");
        return !signal.aborted;
    };
    if(!await current()) return;
    const selection=await captureRecognition(options);
    if(!selection || !await current()) return;
    report(english?"Recognizing…":"正在识别…");
    const card=await read(selection);
    if(!await current()) return;
    report(card.warning || (english?"Recognition complete":"识别完成"));
    if(!selection.exit || card.review) pin(card);
    if(card.review) return;
    if(options.intent==="submit") {
        let written=false;
        try {written=await fill(card);}
        finally {if(!written && selection.exit && !signal.aborted) pin(card);}
        if(!written || !await current()) return;
    }
    if(selection.exit) {
        try {await navigator.clipboard.writeText(card.text);}
        catch {
            pin(card);
            report(english?"Use Copy on the result card.":"浏览器未允许自动复制，请在识别结果中点复制");
            return;
        }
        if(await current()) close();
    }
}
