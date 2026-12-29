const strength=(pixels,i)=>255-Math.min(pixels[i],pixels[i+1],pixels[i+2]);

// Only review a single connected glyph. Separate entries must be read with
// their original layout and must never collapse to a single answer.
export function singleInkBounds(pixels,width,height) {
    const size=width*height;
    if(size<4 || size>1_000_000) return;
    const mask=new Uint8Array(size);
    let start=-1,count=0,left=width,top=height,right=-1,bottom=-1;
    for(let i=0;i<size;i++) {
        if(strength(pixels,i*4)<50) continue;
        mask[i]=1;start=i;count++;
        const x=i%width,y=Math.floor(i/width);
        left=Math.min(left,x);right=Math.max(right,x);
        top=Math.min(top,y);bottom=Math.max(bottom,y);
    }
    const w=right-left+1,h=bottom-top+1;
    if(count<16 || h<20 || w/h<.1 || w/h>1.35) return;
    const queue=new Int32Array(count);
    let head=0,tail=1;
    queue[0]=start;mask[start]=0;
    while(head<tail) {
        const at=queue[head++],x=at%width,y=Math.floor(at/width);
        for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++) {
            const nx=x+dx,ny=y+dy;
            if(nx<0 || nx>=width || ny<0 || ny>=height) continue;
            const next=ny*width+nx;
            if(mask[next]) {mask[next]=0;queue[tail++]=next;}
        }
    }
    if(tail!==count) return;
    return {left,top,width:w,height:h};
}

export async function prepareIsolatedInk(png) {
    const image=new Image();image.src=png;await image.decode();
    const canvas=document.createElement("canvas");
    canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
    if(canvas.width*canvas.height>1_000_000) return;
    const context=canvas.getContext("2d",{willReadFrequently:true});
    context.fillStyle="white";context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0);
    if(!singleInkBounds(context.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height)) return;
    // Center the same original strokes on a neutral square at two scales.
    // Thin strokes are darkened and widened by only two output pixels.
    const side=512;
    canvas.width=canvas.height=side;
    return [240,120].map(extent=>{
        const scale=extent/Math.max(image.naturalWidth,image.naturalHeight);
        const w=image.naturalWidth*scale,h=image.naturalHeight*scale;
        context.fillStyle="white";context.fillRect(0,0,side,side);
        context.drawImage(image,(side-w)/2,(side-h)/2,w,h);
        const pixels=context.getImageData(0,0,side,side).data;
        const output=new Uint8ClampedArray(pixels.length).fill(255);
        for(let i=0;i<side*side;i++) {
            const ink=strength(pixels,i*4);
            if(ink<50) continue;
            const x=i%side,y=Math.floor(i/side),shade=255-Math.min(255,ink*2);
            for(let dy=-2;dy<=2;dy++) for(let dx=-2;dx<=2;dx++) {
                if(dx*dx+dy*dy>4 || x+dx<0 || x+dx>=side || y+dy<0 || y+dy>=side) continue;
                const at=((y+dy)*side+x+dx)*4;
                output[at]=output[at+1]=output[at+2]=Math.min(output[at],shade);
            }
        }
        context.putImageData(new ImageData(output,side,side),0,0);
        return canvas.toDataURL("image/png");
    });
}

function isolatedGlyph(result) {
    if(!Array.isArray(result?.formulas) || result.formulas.length!==1 || typeof result.formulas[0]!=="string") return;
    const readings=result?.sourceFormulas ?? result?.formulas;
    if(!Array.isArray(readings) || readings.length!==1 || typeof readings[0]!=="string") return;
    const value=readings[0].trim();
    if(/^[\p{L}\p{N}+\-−=<>×÷±]$/u.test(value) ||
        /^\\(?:alpha|beta|gamma|delta|epsilon|theta|lambda|mu|pi|rho|sigma|phi|omega|infty|pm|times|div|leq|geq|neq|cdot)$/.test(value)) return value;
}

export async function confirmIsolatedGlyph(views,read) {
    if(!views || views.length!==2) return;
    const first=await read(views[0]);
    const glyph=isolatedGlyph(first);
    if(!glyph) return;
    const second=await read(views[1]);
    if(glyph===isolatedGlyph(second) && first.formulas[0]===second.formulas[0]) return first;
}
