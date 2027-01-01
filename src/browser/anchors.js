import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

// PageInk's text-anchor approach with a strict uniqueness check. Never assume
// that a perfect text score identifies a single occurrence (e.g. answer rows).
const candidates="p,li,h1,h2,h3,h4,h5,h6,pre,td,blockquote,figure,img,[data-question-id],[id^='step-'],[id^='question-'],.questionWidget";
const normalized=node=>(node.tagName==="IMG"?node.currentSrc:node.textContent||"").replace(/\s+/gu," ").trim().slice(0,500);
const academy=()=>/^(?:www\.)?mathacademy\.com$/.test(location.hostname);
const digest=value=>bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))));
// A saved dropdown answer can differ on return. Keep the surrounding
// question text as a second, strict check for the same unique MA element.
function staticQuote(node) {
    if(!node.id || !academy() || !node.querySelector(".selectListFrame")) return;
    const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
    let text="";
    for(let child=walker.nextNode();child;child=walker.nextNode()) {
        if(!child.parentElement.closest(".selectListFrame")) text+=child.data;
        if(text.length>=1000) break;
    }
    return text.replace(/\s+/gu," ").trim().slice(0,500) || undefined;
}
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
function geometry(node) {
    const rect=node.getBoundingClientRect();
    const zoom=rect.width / (node.offsetWidth || rect.width || 1);
    return {x:rect.x,y:rect.y,zoom:zoom || 1};
}
function anchorOf(node) {
    const quote=normalized(node), fixed=staticQuote(node);
    if(academy()) return {tag:node.tagName,idHash:node.id?digest(node.id):undefined,
        quoteHash:digest(quote),staticQuoteHash:fixed?digest(fixed):undefined,...geometry(node)};
    return {tag:node.tagName,id:node.id,quote,staticQuote:fixed,...geometry(node)};
}
export function locate(bounds,scale,host) {
    const hit=under((bounds.left+bounds.right)/(2*scale),(bounds.top+bounds.bottom)/(2*scale),host);
    const block=hit?.closest(candidates);
    const parent=scrollParent(hit);
    const nested=parent!==document.scrollingElement;
    const anchor={scale,x:window.scrollX,y:window.scrollY};
    if(block && (!nested || !block.contains(parent)) && normalized(block)) return {...anchor,block:anchorOf(block)};
    if(nested) return {...anchor,parent:anchorOf(parent),sx:parent.scrollLeft,sy:parent.scrollTop};
    return anchor;
}
// MA mutates the visible dropdown label inside the step after every answer.
// Drafts are already scoped to the task, question and attempt. An exact,
// unique question element remains valid even for older, pre-fill quotes.
function sameBlock(node,anchor,quote=normalized(node)) {
    if(node.tagName!==anchor.tag) return false;
    if(anchor.quoteHash) {
        if(digest(quote)===anchor.quoteHash) return true;
        if(!anchor.idHash || !node.id || digest(node.id)!==anchor.idHash || !academy()) return false;
        const fixed=staticQuote(node);
        return (/^step-q\d+$/.test(node.id) || (anchor.staticQuoteHash && fixed && digest(fixed)===anchor.staticQuoteHash)) &&
            document.querySelectorAll("#"+CSS.escape(node.id)).length===1;
    }
    if(quote===anchor.quote) return true;
    return node.id===anchor.id && academy() &&
        (/^step-q\d+$/.test(node.id) || (anchor.staticQuote && staticQuote(node)===anchor.staticQuote)) &&
        document.querySelectorAll("#"+CSS.escape(node.id)).length===1;
}
function resolve(anchor) {
    if(anchor.quoteHash) {
        if(!/^[A-Z][A-Z0-9-]*$/.test(anchor.tag)) return;
        const elements=Array.from(document.getElementsByTagName(anchor.tag));
        const direct=anchor.idHash && elements.find(node=>node.id && digest(node.id)===anchor.idHash);
        if(direct && sameBlock(direct,anchor)) return direct;
        const matches=elements.filter(node=>node.getClientRects().length && digest(normalized(node))===anchor.quoteHash);
        return matches.length===1?matches[0]:undefined;
    }
    const direct=anchor.id && document.getElementById(anchor.id);
    if(direct && sameBlock(direct,anchor)) return direct;
    if (!anchor.quote || !/^[A-Z][A-Z0-9-]*$/.test(anchor.tag)) return;
    const matches=Array.from(document.getElementsByTagName(anchor.tag)).filter(node=>
        normalized(node)===anchor.quote && node.getClientRects().length);
    if(matches.length===1) return matches[0];
}
export function project(objects,scale,cache) {
    // Many strokes share a paragraph or step. Measure each element once per
    // projection, including when the page is resized or a scrollport moves.
    const duplicate=new Map(),measured=new Map();
    function measure(node) {
        if(!measured.has(node)) {
            const visible=node.getClientRects().length;
            const parent=visible && academy() && scrollParent(node);
            let clip;
            if(parent && parent!==document.scrollingElement) {
                const box=parent.getBoundingClientRect();
                clip={x:(box.left+parent.clientLeft)*scale,y:(box.top+parent.clientTop)*scale,
                    width:parent.clientWidth*scale,height:parent.clientHeight*scale};
            }
            measured.set(node,{quote:normalized(node),pos:visible?geometry(node):null,clip,checks:new Map()});
        }
        return measured.get(node);
    }
    function matches(node,wanted) {
        const {quote,checks}=measure(node);
        if(node.tagName===wanted.tag && quote===wanted.quote) return true;
        const key=JSON.stringify([wanted.id,wanted.tag,wanted.staticQuote,wanted.idHash,wanted.quoteHash,wanted.staticQuoteHash]);
        if(!checks.has(key)) checks.set(key,sameBlock(node,wanted,quote));
        return checks.get(key);
    }
    return objects.map(({key,anchor})=>{
        if (!anchor) return [key,{x:0,y:0,scale:1}];
        let dx=anchor.x-scrollX,dy=anchor.y-scrollY,zoom=1,clip;
        const wanted=anchor.block || anchor.parent;
        if(wanted) {
            let node=cache.get(key);
            if(!node?.isConnected || !matches(node,wanted)) {
                const name=JSON.stringify([wanted.tag,wanted.id,wanted.quote,wanted.staticQuote,wanted.idHash,wanted.quoteHash,wanted.staticQuoteHash]);
                if(!duplicate.has(name)) duplicate.set(name,resolve(wanted));
                node=duplicate.get(name);
            }
            if(!node || !measure(node).pos) return [key,{hidden:true}];
            cache.set(key,node);
            const pos=measure(node).pos;
            clip=measure(node).clip;
            zoom=pos.zoom/wanted.zoom;
            dx=pos.x-wanted.x*zoom+(anchor.parent ? anchor.sx*zoom-node.scrollLeft : 0);
            dy=pos.y-wanted.y*zoom+(anchor.parent ? anchor.sy*zoom-node.scrollTop : 0);
        }
        return [key,{x:dx*scale,y:dy*scale,scale:scale/anchor.scale*zoom,clip}];
    });
}
