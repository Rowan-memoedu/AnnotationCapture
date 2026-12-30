const roman = ["I", "II", "III", "IV", "V", "VI"];
const combinationLabel=/\b(?:only|and|both|all|none|neither)\b|[,\&]/i;

function statementSet(value, family, count) {
    const text=value.trim().replace(/^\$+|\$+$/g,"").replace(/^\\(?:text|mathrm)\{([^{}]*)\}$/,"$1").trim();
    if(/^(?:none|neither)(?: of (?:the above|these|the statements))?$/i.test(text)) return [];
    if(/^(?:all|all of (?:the above|these|the statements))$/i.test(text)) return Array.from({length:count},(_,i)=>i+1);
    let list=text.replace(/^(?:statements?\s+|both\s+)/i,"").replace(/\s+only$/i,"").trim();
    if(family==="roman"&&/^I(?:\s+I){1,2}$/i.test(list)) list=list.replace(/\s+/g,"");
    const tokens=list.replace(/,\s+and\b/gi," and").split(/\s*(?:,|\band\b|&)\s*/i);
    if(!tokens.length) return;
    const ids=tokens.map(token=>family==="roman"?roman.indexOf(token.toUpperCase())+1:/^[1-6]$/.test(token)?Number(token):0);
    if(ids.some(id=>id<1||id>count)||new Set(ids).size!==ids.length) return;
    return ids.sort((a,b)=>a-b);
}

export function statementOption(field, layout, selected) {
    const labels=field.optionLabels;
    if(!Array.isArray(labels)||labels.length!==field.options.length||
        !labels.some(label=>combinationLabel.test(label))) return;
    const sets=labels.map(label=>statementSet(label,layout.family,layout.rows.length));
    if(sets.some(set=>!set)) return;
    const wanted=[...selected].sort((a,b)=>a-b).join(",");
    const matches=sets.flatMap((set,index)=>set.join(",")===wanted?[field.options[index]]:[]);
    return matches.length===1?matches[0]:undefined;
}

export function statementTextChoices(field,written) {
    const labels=field.optionLabels;
    if(!Array.isArray(labels)||labels.length!==field.options.length||
        !labels.some(label=>combinationLabel.test(label))) return;
    const parse=(value,family)=>/^(?:all|all of (?:the above|these|the statements))$/i.test(value.trim())?"all":statementSet(value,family,6);
    for(const family of ["roman","number"]) {
        const sets=labels.map(label=>parse(label,family));
        if(sets.some(set=>!set)||new Set(sets.filter(set=>set!=="all").flat()).size<2) continue;
        const wanted=parse(written,family);
        if(!wanted) return [];
        return sets.flatMap((set,index)=>set==="all"||wanted==="all"?set===wanted?[field.options[index]]:[]:
            set.join(",")===wanted.join(",")?[field.options[index]]:[]);
    }
}

function components(pixels,width,height) {
    const size=width*height, mask=new Uint8Array(size),queue=new Int32Array(size),result=[];
    for(let i=0;i<size;i++) if(Math.min(pixels[4*i],pixels[4*i+1],pixels[4*i+2])<185) mask[i]=1;
    for(let i=0;i<size;i++) {
        if(!mask[i]) continue;
        let head=0,tail=1,x0=width,y0=height,x1=0,y1=0;
        const columns=new Map();
        queue[0]=i;mask[i]=0;
        while(head<tail) {
            const at=queue[head++],x=at%width,y=Math.floor(at/width);
            const column=columns.get(x);
            if(column) {
                column.count++;column.total+=y;column.min=Math.min(column.min,y);column.max=Math.max(column.max,y);
            } else columns.set(x,{count:1,total:y,min:y,max:y});
            x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
            for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++) {
                const nx=x+dx,ny=y+dy;if(nx<0||nx>=width||ny<0||ny>=height) continue;
                const next=ny*width+nx;if(mask[next]) {mask[next]=0;queue[tail++]=next;}
            }
        }
        if(tail>=4) result.push({x0,x1,y0,y1,columns});
    }
    return result;
}

function checkShape(part) {
    const w=part.x1-part.x0+1,h=part.y1-part.y0+1;
    if(w<5||h<4||w/h<.45||w/h>3.5) return false;
    const occupied=[...part.columns].sort(([a],[b])=>a-b).map(([x,column])=>({x:x-part.x0,
        y:column.total/column.count,span:column.max-column.min}));
    if(occupied.length<w*.85||occupied.filter(c=>c.span>Math.max(4,h*.38)).length>occupied.length*.3) return false;
    const edge=Math.max(1,Math.round(w*.12));
    const left=occupied.slice(0,edge).reduce((sum,c)=>sum+c.y,0)/edge;
    const right=occupied.slice(-edge).reduce((sum,c)=>sum+c.y,0)/edge;
    const bend=occupied.reduce((a,b)=>a.y>b.y?a:b);
    if(bend.x<w*.15||bend.x>w*.66||bend.y-left<h*.2||bend.y-right<h*.38||left-right<h*.1) return false;
    let backtracking=0;
    for(let i=1;i<occupied.length;i++) {
        const difference=occupied[i].y-occupied[i-1].y;
        backtracking+=Math.max(0,occupied[i].x<=bend.x?-difference:difference);
    }
    return backtracking<h*.5;
}

export function markedStatements(pixels,width,height,crop,layout) {
    if(!crop?.scale||!layout?.rows?.length||width*height>4_000_000) return null;
    const parts=components(pixels,width,height);
    const checks=parts.filter(checkShape);
    const geometry=part=>({x:(crop.left+(part.x0+part.x1+1)/2*crop.width/width)/crop.scale,
        y:(crop.top+(part.y0+part.y1+1)/2*crop.height/height)/crop.scale,
        width:(part.x1-part.x0+1)*crop.width/width/crop.scale,
        height:(part.y1-part.y0+1)*crop.height/height/crop.scale});
    const rows=layout.rows;
    if(!checks.length) {
        const near=parts.length&&parts.length<=rows.length*2&&parts.every(part=>{
            const {x,y,width:markWidth,height:markHeight}=geometry(part);
            return markWidth<=84&&markHeight<=70&&rows.some(row=>x>=row.x-40&&x<=row.x+row.width+30&&Math.abs(y-row.y-row.height/2)<=Math.max(9,row.height*.85));
        });
        return near?{ambiguous:true}:null;
    }
    const selected=new Set();
    if(checks.length!==parts.length) return {ambiguous:true};
    for(const part of checks) {
        const {x,y,width:markWidth,height:markHeight}=geometry(part);
        if(markWidth<4||markWidth>84||markHeight<4||markHeight>70) return {ambiguous:true};
        const ranked=rows.map((row,index)=>({row,index,distance:Math.abs(y-row.y-row.height/2)})).sort((a,b)=>a.distance-b.distance);
        const best=ranked[0],other=ranked[1],row=best.row;
        const gap=other?Math.abs(row.y+row.height/2-other.row.y-other.row.height/2):Infinity;
        if(x<row.x-40||x>row.x+row.width+30||best.distance>Math.max(9,row.height*.85)||
           other&&other.distance-best.distance<Math.max(3,gap*.17)||markHeight>gap*1.65||selected.has(row.id)) return {ambiguous:true};
        selected.add(row.id);
    }
    return {selected:[...selected]};
}

export async function readStatementMarks(png,crop,layout) {
    if(!layout) return null;
    const image=new Image();image.src=png;await image.decode();
    const canvas=document.createElement("canvas");canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
    if(canvas.width*canvas.height>4_000_000) return null;
    const context=canvas.getContext("2d",{willReadFrequently:true});
    context.fillStyle="white";context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(image,0,0);
    return markedStatements(context.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height,crop,layout);
}
