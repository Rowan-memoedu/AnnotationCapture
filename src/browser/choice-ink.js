import {choiceHasUnits} from "./choice-content.js";

// Tiny disconnected marks can disappear during vision-model downsampling.
// Prepare two high-contrast views without inventing new disconnected strokes.
export function normalizeChoiceInk(pixels,width,height) {
    const size=width*height;
    if(size>1000000 || size<4) return;
    const strength=new Uint8Array(size), mask=new Uint8Array(size);
    for(let i=0;i<size;i++) {
        const p=4*i;
        strength[i]=Math.round((255-Math.min(pixels[p],pixels[p+1],pixels[p+2]))*pixels[p+3]/255);
        mask[i]=strength[i]>70?1:0;
    }
    const queue=new Int32Array(size), small=new Uint8Array(size);
    const limit=Math.max(5,Math.min(32,Math.round(height*.17)));
    let components=0, smallCount=0;
    for(let index=0;index<size;index++) {
        if(mask[index]!==1) continue;
        components++;
        let head=0,tail=1,x0=width,y0=height,x1=0,y1=0;
        queue[0]=index;mask[index]=2;
        while(head<tail) {
            const at=queue[head++],x=at%width,y=Math.floor(at/width);
            x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
            for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++) {
                const a=x+dx,b=y+dy;
                if(a<0 || a>=width || b<0 || b>=height) continue;
                const next=b*width+a;
                if(mask[next]===1) {mask[next]=2;queue[tail++]=next;}
            }
        }
        if(tail>=3 && Math.max(x1-x0+1,y1-y0+1)<=limit) {
            smallCount++;
            for(let i=0;i<tail;i++) small[queue[i]]=1;
        }
    }
    if(components<2 || !smallCount || smallCount===components) return;
    const pad=12,outWidth=width+pad*2,outHeight=height+pad*2;
    function contrast(radius,markRadius) {
        const gray=new Uint8Array(outWidth*outHeight).fill(255);
        for(let i=0;i<size;i++) {
            const coverage=strength[i];
            if(coverage<16) continue;
            const x=i%width+pad,y=Math.floor(i/width)+pad;
            const r=small[i]?markRadius:radius;
            for(let dy=-r;dy<=r;dy++) for(let dx=-r;dx<=r;dx++) {
                if(dx*dx+dy*dy>r*r) continue;
                const at=(y+dy)*outWidth+x+dx;
                gray[at]=Math.min(gray[at],255-coverage);
            }
        }
        const result=new Uint8ClampedArray(gray.length*4);
        for(let i=0;i<gray.length;i++) {
            const p=i*4;
            result[p]=result[p+1]=result[p+2]=gray[i];result[p+3]=255;
        }
        return result;
    }
    const mark=Math.max(2,Math.min(5,Math.round(height*.018)));
    return {width:outWidth,height:outHeight,primary:contrast(1,mark),review:contrast(2,mark+1)};
}

export async function prepareChoiceInk(png) {
    const image=new Image();image.src=png;await image.decode();
    const canvas=document.createElement("canvas");
    canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(image,0,0);
    const normalized=normalizeChoiceInk(ctx.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height);
    if(!normalized) return {png};
    canvas.width=normalized.width;canvas.height=normalized.height;
    const encode=pixels=>{
        ctx.putImageData(new ImageData(pixels,canvas.width,canvas.height),0,0);
        return canvas.toDataURL("image/png");
    };
    return {png:encode(normalized.primary),reviewPng:encode(normalized.review)};
}

export function choiceNeedsComponentReview(labels=[]) {
    return labels.some(label=>{
        const value=label.trim();
        if(!/^\$.*\$$/.test(value) && !/[+*/^=<>≤≥−-]/.test(value)) return false;
        if(choiceHasUnits([value]) || /\\(?:text|textrm|mathrm)\b/.test(value)) return false;
        const glyphs=value.replace(/\\[A-Za-z]+/g," ");
        const roots=value.replace(/\\(?!sqrt\b)[A-Za-z]+/g," ");
        return /[A-Za-zα-ωΑ-Ω]/.test(glyphs) && (/\\sqrt(?:\[[^\]]*\])?\s*\{(?:[^{}]|\{[^{}]*\})*?[A-Za-zα-ωΑ-Ω]/.test(roots) ||
            /[A-Za-zα-ωΑ-Ω]\s*(?:\^\s*\{?\d+\}?\s*)?[A-Za-zα-ωΑ-Ω]/.test(glyphs));
    });
}

// The lower panels are magnified copies of connected components of the
// original image. They let a second vision pass inspect individual glyphs
// without using any printed options or rearranging the complete expression.
export async function prepareComponentReview(png) {
    const image=new Image();image.src=png;await image.decode();
    const source=document.createElement("canvas"),w=source.width=image.naturalWidth,h=source.height=image.naturalHeight;
    if(w*h<4 || w*h>1_000_000) return;
    const context=source.getContext("2d",{willReadFrequently:true});
    context.fillStyle="white";context.fillRect(0,0,w,h);context.drawImage(image,0,0);
    const pixels=context.getImageData(0,0,w,h).data;
    const mask=new Uint8Array(w*h),queue=new Int32Array(w*h),parts=[];
    for(let i=0;i<w*h;i++) mask[i]=Math.min(pixels[i*4],pixels[i*4+1],pixels[i*4+2])<205?1:0;
    for(let i=0;i<w*h;i++) {
        if(!mask[i]) continue;
        mask[i]=0;queue[0]=i;
        let head=0,tail=1,x0=w,y0=h,x1=0,y1=0;
        while(head<tail) {
            const index=queue[head++],x=index%w,y=Math.floor(index/w);
            x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
            for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++) {
                const nx=x+dx,ny=y+dy;
                if(nx<0 || nx>=w || ny<0 || ny>=h) continue;
                const next=ny*w+nx;
                if(mask[next]) {mask[next]=0;queue[tail++]=next;}
            }
        }
        if(tail>=4) parts.push({x:x0,y:y0,w:x1-x0+1,h:y1-y0+1});
        if(parts.length>24) return;
    }
    if(parts.length<2) return;
    parts.sort((a,b)=>a.x-b.x||a.y-b.y);
    const cell=112,columns=Math.min(parts.length,7),width=Math.max(640,columns*cell),top=260;
    const target=document.createElement("canvas");
    target.width=width;target.height=top+Math.ceil(parts.length/columns)*cell;
    const out=target.getContext("2d");
    out.fillStyle="white";out.fillRect(0,0,width,target.height);
    const upperScale=Math.min((width-30)/w,(top-30)/h);
    out.drawImage(source,(width-w*upperScale)/2,(top-h*upperScale)/2,w*upperScale,h*upperScale);
    out.fillStyle="#f5f5f5";out.fillRect(0,top,width,target.height-top);
    for(const [index,part] of parts.entries()) {
        const x=index%columns*cell,y=top+Math.floor(index/columns)*cell;
        out.fillStyle="white";out.fillRect(x+3,y+3,cell-6,cell-6);
        const scale=Math.min((cell-22)/part.w,(cell-22)/part.h,8);
        out.drawImage(source,part.x,part.y,part.w,part.h,x+(cell-part.w*scale)/2,y+(cell-part.h*scale)/2,part.w*scale,part.h*scale);
    }
    return target.toDataURL("image/png");
}
