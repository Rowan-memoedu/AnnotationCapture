export async function asPng(blob) {
    if(typeof blob==="string") return blob;
    return new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=()=>reject(reader.error);
        reader.readAsDataURL(blob);
    });
}
export async function chooseArea(container,signal) {
    const box=document.createElement("div"),rect=document.createElement("i");
    box.className="inkCrop";
    box.tabIndex=0;
    box.append(rect);
    container.append(box);
    box.focus({preventScroll:true});
    let cancel;
    try {
        return await new Promise((resolve,reject)=>{
            cancel=()=>reject(Error("已取消框选"));
            signal.addEventListener("abort",cancel,{once:true});
            box.onkeydown=e=>{if(e.key==="Escape") {e.preventDefault();e.stopPropagation();cancel();}};
            let x,y;
            box.onpointerdown=e=>{
                x=e.clientX;y=e.clientY;
                box.setPointerCapture(e.pointerId);
            };
            box.onpointermove=e=>{
                if(x===undefined) return;
                Object.assign(rect.style,{left:Math.min(x,e.clientX)+"px",top:Math.min(y,e.clientY)+"px",
                    width:Math.abs(e.clientX-x)+"px",height:Math.abs(e.clientY-y)+"px"});
            };
            box.onpointerup=e=>{
                box.onpointermove(e);
                const area=rect.getBoundingClientRect();
                if(area.width<5 || area.height<5) cancel();
                else resolve(area);
            };
            box.onpointercancel=cancel;
        });
    } finally {signal.removeEventListener("abort",cancel);box.remove();}
}
export async function cropImage(source,area,bounds) {
    const image=new Image();
    image.src=await asPng(source);
    await image.decode();
    const sx=image.width/bounds.width,sy=image.height/bounds.height;
    if(![sx,sy].every(n=>Number.isFinite(n)&&n>0) || area.width*area.height*sx*sy>16777216) throw Error("请缩小选区");
    const canvas=document.createElement("canvas");
    canvas.width=Math.round(area.width*sx);canvas.height=Math.round(area.height*sy);
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="white";
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,(bounds.left-area.left)*sx,(bounds.top-area.top)*sy);
    const png=await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error("无法读取选区"))));
    return {png,crop:{left:area.left*sx,top:area.top*sy,width:canvas.width,height:canvas.height,scale:sx}};
}
