// PageInk's text-anchor approach with a strict uniqueness check. Never assume
// that a perfect text score identifies a single occurrence (e.g. answer rows).
const candidates="p,li,h1,h2,h3,h4,h5,h6,pre,td,blockquote,figure,img,[data-question-id],[id^='step-'],[id^='question-'],.questionWidget";
const normalized=node=>(node.tagName==="IMG"?node.currentSrc:node.textContent||"").replace(/\s+/gu," ").trim().slice(0,500);
function scrollParent(node) {
    for(let parent=node;parent && parent!==document.body;parent=parent.parentElement) {
        if(/auto|scroll/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight>parent.clientHeight) return parent;
    }
    return document.scrollingElement;
}
function under(x,y,host) {
    return document.elementsFromPoint(x,y).find(node=>node!==host && !host.contains(node));
}
export function wheel({x,y,dx,dy},host) {
    const target=scrollParent(under(x,y,host));
    const before=target.scrollTop;
    target.scrollBy(dx,dy);
    if(dy && target.scrollTop===before && target!==document.scrollingElement) window.scrollBy(dx,dy);
}
function anchorOf(node) {
    const rect=node.getBoundingClientRect();
    const zoom=rect.width / (node.offsetWidth || rect.width || 1);
    return {tag:node.tagName,id:node.id,quote:normalized(node),x:rect.x,y:rect.y,zoom:zoom || 1};
}
export function locate(bounds,scale,host) {
    const hit=under((bounds.left+bounds.right)/(2*scale),(bounds.top+bounds.bottom)/(2*scale),host);
    const block=hit?.closest(candidates);
    const parent=scrollParent(hit);
    const nested=parent!==document.scrollingElement;
    const anchor={scale,x:window.scrollX,y:window.scrollY};
    if(block && normalized(block)) return {...anchor,block:anchorOf(block)};
    if(nested) return {...anchor,parent:anchorOf(parent),sx:parent.scrollLeft,sy:parent.scrollTop};
    return anchor;
}
// MA mutates the visible dropdown label inside the step after every answer.
// Drafts are already scoped to the task, question and attempt. An exact,
// unique question element remains valid even for older, pre-fill quotes.
function sameBlock(node,anchor) {
    if(node.tagName!==anchor.tag) return false;
    if(normalized(node)===anchor.quote) return true;
    return node.id===anchor.id && /^step-q\d+$/.test(node.id) &&
        /^(?:www\.)?mathacademy\.com$/.test(location.hostname) &&
        document.querySelectorAll("#"+node.id).length===1;
}
function resolve(anchor) {
    const direct=anchor.id && document.getElementById(anchor.id);
    if(direct && sameBlock(direct,anchor)) return direct;
    if (!anchor.quote || !/^[A-Z][A-Z0-9-]*$/.test(anchor.tag)) return;
    const matches=Array.from(document.getElementsByTagName(anchor.tag)).filter(node=>
        normalized(node)===anchor.quote && node.getClientRects().length);
    if(matches.length===1) return matches[0];
}
export function project(objects,scale,cache) {
    const duplicate=new Map();
    return objects.map(({key,anchor})=>{
        if (!anchor) return [key,{x:0,y:0,scale:1}];
        let dx=anchor.x-scrollX,dy=anchor.y-scrollY, zoom=1;
        const wanted=anchor.block || anchor.parent;
        if(wanted) {
            let node=cache.get(key);
            if(!node?.isConnected || !sameBlock(node,wanted)) {
                const name=JSON.stringify(wanted);
                if(!duplicate.has(name)) duplicate.set(name,resolve(wanted));
                node=duplicate.get(name);
            }
            if(!node || !node.getClientRects().length) return [key,{hidden:true}];
            cache.set(key,node);
            const pos=anchorOf(node);
            zoom=pos.zoom/wanted.zoom;
            dx=pos.x-wanted.x*zoom+(anchor.parent ? anchor.sx*zoom-node.scrollLeft : 0);
            dy=pos.y-wanted.y*zoom+(anchor.parent ? anchor.sy*zoom-node.scrollTop : 0);
        }
        return [key,{x:dx*scale,y:dy*scale,scale:scale/anchor.scale*zoom}];
    });
}
