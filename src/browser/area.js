import {inkBounds,inkCropPadding,selectedRect} from "../../lib/annotation";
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
    image.src=await asPng(source);
    await image.decode();
    return image;
}

// A sufficiently large, visually single-line selection does not need a
// larger vision input. Keep the enlarged path for small or stacked marks,
// superscripts, isolated glyphs and other uncertain layouts.
function clearCalculationLine(pixels,width,height) {
    if(height<160 || width*height>1_000_000) return false;
    const size=width*height,mask=new Uint8Array(size),queue=new Int32Array(size),parts=[];
    for(let i=0;i<size;i++) mask[i]=Math.min(pixels[4*i],pixels[4*i+1],pixels[4*i+2])<205?1:0;
    for(let start=0;start<size;start++) {
        if(!mask[start]) continue;
        mask[start]=0;queue[0]=start;
        let head=0,tail=1,x0=width,x1=0,y0=height,y1=0;
        while(head<tail) {
            const at=queue[head++],x=at%width,y=Math.floor(at/width);
            x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
            for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++) {
                const nx=x+dx,ny=y+dy;
                if(nx<0 || nx>=width || ny<0 || ny>=height) continue;
                const next=ny*width+nx;
                if(mask[next]) {mask[next]=0;queue[tail++]=next;}
            }
        }
        if(tail>=4) parts.push({width:x1-x0+1,height:y1-y0+1,top:y0,bottom:y1});
        if(parts.length>24) return false;
    }
    if(parts.length<2) return false;
    const top=Math.min(...parts.map(part=>part.top)),bottom=Math.max(...parts.map(part=>part.bottom));
    const extent=bottom-top+1;
    if(extent<100) return false;
    return parts.every(part=>{
        const center=((part.top+part.bottom)/2-top)/extent;
        return center>=.27 && center<=.73 && Math.max(part.width,part.height)>=extent*.25 &&
            part.width<=extent*1.4 && !(part.height<extent*.18 && part.width>extent*.75);
    });
}

// Small colored ink selections can lose digit detail in the upstream vision
// encoder. Enlarge the grayscale view without moving or thickening strokes.
// Keep page screenshots and non-calculation formats in the original color.
export async function prepareCalculationInk(png,format,screen=false) {
    if(screen || !format?.startsWith("calculator")) return png;
    const image=await decode(png);
    const {naturalWidth:width,naturalHeight:height}=image;
    const ratio=Math.min(3,360/height,Math.sqrt(4_000_000/(width*height)));
    if(ratio<=1) return png;
    const source=document.createElement("canvas");
    source.width=width;source.height=height;
    const ctx=source.getContext("2d",{willReadFrequently:true});
    ctx.fillStyle="white";ctx.fillRect(0,0,width,height);
    ctx.drawImage(image,0,0);
    const pixels=ctx.getImageData(0,0,width,height);
    if(clearCalculationLine(pixels.data,width,height)) return png;
    for(let i=0;i<pixels.data.length;i+=4) {
        const gray=Math.round(.299*pixels.data[i]+.587*pixels.data[i+1]+.114*pixels.data[i+2]);
        pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=gray;
    }
    ctx.putImageData(pixels,0,0);
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.floor(width*ratio));canvas.height=Math.max(1,Math.floor(height*ratio));
    const output=canvas.getContext("2d");
    output.imageSmoothingQuality="high";
    output.drawImage(source,0,0,canvas.width,canvas.height);
    const normalized=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    return normalized && normalized.size<=3_000_000?normalized:png;
}

// Reuse the desktop ink mask and padding for both hosts. Paper snapshots
// can be opaque, so derive coverage against the same white background as OCR.
function inkRect(image,selection,local) {
    const {x,y,width,height}=selection;
    const mask=document.createElement("canvas");
    const ratio=Math.min(1,Math.sqrt(4_000_000/(width*height)));
    const w=mask.width=Math.max(1,Math.floor(width*ratio));
    const h=mask.height=Math.max(1,Math.floor(height*ratio));
    const ctx=mask.getContext("2d",{willReadFrequently:true});
    ctx.fillStyle="white";
    ctx.fillRect(0,0,w,h);
    ctx.drawImage(image,x,y,width,height,0,0,w,h);
    const pixels=ctx.getImageData(0,0,w,h).data;
    for(let i=0;i<pixels.length;i+=4)
        pixels[i+3]=pixels[i]>248 && pixels[i+1]>248 && pixels[i+2]>248?0:255;
    const bounds=inkBounds(pixels,w,h);
    if(!bounds) throw Error(local("选区没有批注笔迹，请重新框选","No ink here. Select your writing."));
    // Clip to the original selection even when adjacent handwriting falls
    // inside the padding. Preserve distances between all selected entries.
    const left=Math.max(0,Math.floor(bounds.x*width/w)-inkCropPadding);
    const top=Math.max(0,Math.floor(bounds.y*height/h)-inkCropPadding);
    const right=Math.min(width,Math.ceil((bounds.x+bounds.width)*width/w)+inkCropPadding);
    const bottom=Math.min(height,Math.ceil((bounds.y+bounds.height)*height/h)+inkCropPadding);
    return {x:x+left,y:y+top,width:right-left,height:bottom-top};
}

async function crop(image,selection,screen,local,page) {
    const rect=screen?selection:inkRect(image,selection,local);
    const {x,y,width,height}=rect;
    // Apply the website's four-megapixel and base64 limits after trimming.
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
        else ctx.drawImage(image,-x,-y);
        // Chromium can defer toBlob to an idle period. Only encode small
        // selections inline, leaving page-sized captures asynchronous.
        const png=canvas.width*canvas.height<=65536 && typeof Uint8Array.fromBase64==="function"
            ? new Blob([Uint8Array.fromBase64(canvas.toDataURL().split(",")[1])],{type:"image/png"})
            : await new Promise(resolve=>canvas.toBlob(resolve));
        if(!png) throw Error(local("无法读取选区","Could not capture this area"));
        if(png.size<=3_000_000) return {png,rect};
        ratio*=Math.min(.85,Math.sqrt(2_900_000/png.size));
    }
    throw Error(local("请缩小选区","Select a smaller area"));
}

export async function captureRecognition({container,layer=container,frame,signal,snapshot,scope,format,intent,preferences,save,
    target,english,screenCapture,prepareFormat,canCalculate=true,canCas=canCalculate}) {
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
    const update=()=>{precision.hidden=select.value!=="calculatorDecimal";prepareFormat?.(select.value);};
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
            // Full-board ink is immutable for this snapshot. Encode locally while
            // the preferences are visible. Never prepare page pixels or send a
            // request here. A change of revision still invalidates the action.
            const allInk={x:0,y:0,width:ink.naturalWidth,height:ink.naturalHeight};
            let prepared,source=ink;
            requestAnimationFrame(()=>{
                if(working || screen || !dialog.open || signal.aborted) return;
                if(full) prepared=crop(ink,allInk,null,local,page).catch(()=>null);
                else if(allInk.width*allInk.height<=4_000_000) {
                    // Decode once to CPU-backed pixels outside the pointer-up
                    // path. Only the final selection is encoded or transmitted.
                    const pixels=document.createElement("canvas");
                    pixels.width=allInk.width;
                    pixels.height=allInk.height;
                    pixels.getContext("2d",{willReadFrequently:true}).drawImage(ink,0,0);
                    source=pixels;
                }
            });
            async function finish(bounds) {
                if(working || !dialog.open) return;
                places.blur();
                working=true;
                dialog.setAttribute("aria-busy","true");
                const request={format:select.value,decimalPlaces:digits,exit:exit.checked};
                try {
                    if((await Promise.all(saves)).includes(false)) return;
                    const ready=full && !screen && prepared?await prepared:null;
                    const image=ready || await crop(source,bounds,screen,local,page);
                    if(!signal.aborted && dialog.open) resolve({...request,...image,selection:bounds,screen:!!screen,bitmapWidth:(screen||ink).naturalWidth});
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
export async function recognizeCapture({read,valid,pin,fill,close,report,feedback,...options}) {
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
    const trace=feedback?.begin({...selection,scope:options.scope},options.intent);
    let card, outcome="error";
    try {
        card=await read(selection,trace);
        if(!await current()) return;
        report(card.warning || (english?"Recognition complete":"识别完成"));
        if(!selection.exit || card.review) pin(card);
        outcome=card.review?"review":"recognized";
        if(card.review) return;
        if(options.intent==="submit") {
            let written=false;
            outcome="fill-failed";
            try {written=await fill(card);}
            finally {if(!written && selection.exit && !signal.aborted) pin(card);}
            if(!written || !await current()) return;
            outcome="filled";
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
    } finally {
        trace?.finish(card,signal.aborted?"aborted":outcome);
    }
}
