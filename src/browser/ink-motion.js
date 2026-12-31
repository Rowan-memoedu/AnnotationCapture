import {formulaImages,images,paintItem} from "../renderer/annotation/whiteboardPaint";

// The editor owns gestures and snapshots. During page motion, paint its
// immutable originals here, in the document's own frame, without waiting
// for a round trip through the extension iframe or copying a screen bitmap.
export function inkMotion(port,mirror) {
    const canvas=document.createElement("canvas");
    canvas.className="inkMotion";
    canvas.hidden=true;
    const context=canvas.getContext("2d");
    const assets=new Map();
    function asset(item) {
        if(item.raster) return [images,item.raster];
        if(item.formula) return [formulaImages,item.formula];
    }
    function prepare(records) {
        const keep=new Set();
        for(const {key,item} of records) {
            const entry=asset(item);
            if(!entry) continue;
            keep.add(key);
            if(assets.has(key)) continue;
            assets.set(key,entry);
            port.postMessage({inkAsset:key});
        }
        for(const [key,[cache,source]] of assets) if(!keep.has(key)) {
            cache.get(source)?.close();
            cache.delete(source);
            assets.delete(key);
        }
    }
    function receive(key,bitmap) {
        const entry=assets.get(key);
        if(!entry) {bitmap.close();return;}
        const [cache,source]=entry;
        cache.set(source,bitmap);
    }
    function paint(records,positions,scale,width,height) {
        if(!context || !width || !height) return false;
        for(const [cache,source] of assets.values()) if(!cache.has(source)) return false;
        const ratio=Math.min(Math.max(scale,devicePixelRatio),8192/Math.max(width,height),
            Math.sqrt(16_777_216/(width*height)));
        const w=Math.round(width*ratio),h=Math.round(height*ratio);
        if(canvas.width!==w) canvas.width=w;
        if(canvas.height!==h) canvas.height=h;
        context.resetTransform();
        context.clearRect(0,0,w,h);
        const sx=w/(width*scale),sy=h/(height*scale);
        for(let i=0;i<records.length;i++) {
            const {item,bounds}=records[i];
            const {x,y,scale:zoom,hidden,clip}=positions[i][1];
            if(hidden) continue;
            if(bounds && (bounds.right*zoom+x < -64 || bounds.bottom*zoom+y < -64 ||
                bounds.left*zoom+x > width*scale+64 || bounds.top*zoom+y > height*scale+64)) continue;
            if(clip) {
                context.save();
                context.setTransform(sx,0,0,sy,0,0);
                context.beginPath();
                context.rect(clip.x,clip.y,clip.width,clip.height);
                context.clip();
            }
            context.setTransform(sx*zoom,0,0,sy*zoom,sx*x,sy*y);
            paintItem(context,item,(width*scale-x)/zoom,false);
            if(clip) context.restore();
        }
        canvas.hidden=false;
        mirror.hidden=true;
        return true;
    }
    return {canvas,prepare,receive,paint};
}
