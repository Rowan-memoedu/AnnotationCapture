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
