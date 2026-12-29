// Personal OCR only transcribes ink. The existing calculator proves supported
// equivalences locally, without sending a learner's answer to the managed API.
const commands=new Set(["frac","dfrac","tfrac","sqrt","left","right","cdot","times","div","pi","sin","cos","tan","ln","log","pm","le","leq","ge","geq","neq","text","mathrm"]);
const normalize=value=>value.trim().replace(/^\$+|\$+$/g,"").replace(/\s+/g," ").trim();
const plainText=value=>normalize(value).replace(/^\\(?:text|mathrm)\{([^{}]*)\}$/,"$1");

function mathSource(value) {
    const source=normalize(value).replace(/\\(?:left|right)\b/g,"")
        .replace(/\\(?:bigg|Bigg|big|Big)[lrm]?(?=\s*[()[\]])/g,"")
        .replace(/\\(?:dfrac|tfrac)(?![A-Za-z])/g,"\\frac");
    if(!source || source.length>400 || [...source.matchAll(/\\([a-z]+)/gi)].some(match=>!commands.has(match[1]))) return;
    const bare=source.replace(/\\[a-z]+/gi,"").replace(/[A-Za-z]{2,}/g,word=>["pi","sin","cos","tan","log","ln","sqrt"].includes(word)?"":word);
    if(/[A-Za-z]{2,}/.test(bare) || !/^[\p{L}\d\s.+*/^%±−<>=≤≥(){}\[\]\-]+$/u.test(bare) || /\\(?:text|mathrm)\b/.test(source)) return;
    const variable=/[A-Za-zα-ωΑ-Ω]/u.test(bare.replace(/\be\b/g,""));
    // Avoid domain-changing simplifications when the handwritten symbolic
    // form has variable denominators, radicals, restricted functions or negative powers.
    // A literal nonzero denominator cannot restrict the expression's domain.
    const domainSource=source.replace(/\\frac\s*(?:\{((?:[^{}]|\{[^{}]*\})*)\}|([A-Za-z0-9]))\s*(?:\{([+-]?(?:\d+(?:\.\d*)?|\.\d+))\}|([0-9]))/g,
        (whole,group,token,denominator,digit)=>Number(denominator??digit)!==0?(group??token):whole);
    const restricted=variable && /\/|\\(?:frac|sqrt|(?:ln|log|tan))(?![A-Za-z])|\^\s*\{?\s*-/.test(domainSource);
    return {source,restricted,variable};
}

const relationPattern=/(<=|>=|!=|=|<|>|≤|≥|\\(?:leq?|geq?|neq)\b)/;
const lengthUnits=new Map([
    ["in","in"],["inch","in"],["inches","in"],["ft","ft"],["foot","ft"],["feet","ft"],
    ["cm","cm"],["centimeter","cm"],["centimeters","cm"],["centimetre","cm"],["centimetres","cm"],
    ["mm","mm"],["millimeter","mm"],["millimeters","mm"],["millimetre","mm"],["millimetres","mm"],
    ["m","m"],["meter","m"],["meters","m"],["metre","m"],["metres","m"],
    ["km","km"],["kilometer","km"],["kilometers","km"],["kilometre","km"],["kilometres","km"],
    ["yd","yd"],["yard","yd"],["yards","yd"],["mi","mi"],["mile","mi"],["miles","mi"],
]);
function unitlessMath(value) {
    const math=mathSource(value);
    return !!(math && !math.variable && !relationPattern.test(math.source));
}
function choiceUnit(value,label=false) {
    const text=normalize(value);
    const wrapper=/^(.+?)\s*\\(?:mathrm|text)\s*\{\s*([A-Za-z]+)\s*\}$/.exec(text);
    const match=wrapper || /^(.+?)(?:\s+|\\[,;:! ]\s*|\\(?:quad|qquad)\s+|~)([A-Za-z]+)$/.exec(text);
    if(!match) return;
    if(label && !wrapper && match[2].length===1) return;
    const number=match[1].replace(/(?:\s|~|\\[,;:! ]|\\(?:quad|qquad))*$/g,"");
    const unit=lengthUnits.get(match[2].toLowerCase());
    if(unit && unitlessMath(number)) return {number,unit};
}
export function choiceHasUnits(labels=[]) {return labels.some(label=>!!choiceUnit(label,true));}

export async function matchPersonalChoice(field,transcription,calculate,explicitOption,decimalPlaces) {
    const {ink,marked,conditions=[]}=transcription;
    const entries=marked?[marked]:ink;
    if(entries.length!==1) return;
    const written=entries[0], normalized=plainText(written);
    const labels=field.optionLabels;
    if(!Array.isArray(labels) || labels.length!==field.options.length) return explicitOption(field,written);
    const units=labels.map((label,index)=>({index,parsed:choiceUnit(label,true)})).filter(item=>item.parsed);
    if(units.length) {
        if(conditions.length) return;
        const distinct=new Set(units.map(item=>item.parsed.unit));
        const explicit=choiceUnit(written);
        const uniform=units.length===labels.length && distinct.size===1;
        const reading=explicit || (uniform && unitlessMath(written)?{number:written,unit:[...distinct][0]}:undefined);
        if(!reading) return explicitOption(field,written);
        const applicable=units.filter(item=>item.parsed.unit===reading.unit);
        if(!applicable.length) return;
        return matchPersonalChoice({...field,options:applicable.map(item=>field.options[item.index]),
            optionLabels:applicable.map(item=>`$${item.parsed.number}$`)},{ink:[reading.number]},calculate,()=>undefined);
    }
    const matches=new Set();
    const math=mathSource(written);
    const textKey=value=>/^[A-Za-z]{2,}(?:[ -][A-Za-z]+)*$/.test(value)?value.toLowerCase():value;
    for(const [index,label] of labels.entries())
        if(textKey(plainText(label))===textKey(normalized)) matches.add(field.options[index]);
    if(math && !math.restricted) {
        const {nerdamer}=await import("../../scripts/build-inputs/calculator/vendor/calculator/symbolic.mjs");
        const convert=source=>{
            const parts=source.split(relationPattern);
            if(parts.length===1) return {expression:nerdamer.convertFromLaTeX(parts[0]).text()};
            if(parts.length!==3) throw Error("Unsupported relation");
            const [l,raw,r]=parts;
            const relation=({"≤":"<=","≥":">=","\\le":"<=","\\leq":"<=","\\ge":">=","\\geq":">=","\\neq":"!="})[raw] || raw;
            const reverse=relation==="<" || relation==="<=";
            const lhs=nerdamer.convertFromLaTeX(reverse?r:l).text(),rhs=nerdamer.convertFromLaTeX(reverse?l:r).text();
            return {lhs,rhs,expression:`(${lhs})-(${rhs})`,
                relation:reverse?(relation==="<"?">":">="):relation};
        };
        let left;
        try {
            left=convert(math.source);
            if(conditions.length) {
                const assignments=conditions.map(condition=>{
                    const match=/^([A-Za-z])\s*=\s*(.+)$/.exec(normalize(condition));
                    if(!match || !mathSource(match[2])) throw Error("Unsupported substitution");
                    return `${match[1]}=${nerdamer.convertFromLaTeX(match[2]).text()}`;
                });
                const expression=await calculate([left.expression,...assignments].join(";"),undefined,true);
                if(!mathSource(expression) || /[A-Za-z]/.test(expression.replace(/sqrt|pi|e/g,""))) return;
                left={expression};
            }
        } catch {return;}
        for(const [index,label] of labels.entries()) {
            const rightSource=mathSource(label);
            if(!rightSource || rightSource.restricted) continue;
            try {
                const right=convert(rightSource.source);
                if(left.relation!==right.relation) continue;
                const sameLeft=left.relation && left.lhs===right.lhs;
                const difference=await calculate(`(${sameLeft?left.rhs:left.expression})-(${sameLeft?right.rhs:right.expression})`,undefined,true);
                if(difference==="0") matches.add(field.options[index]);
                else if(decimalPlaces!==undefined && !left.relation && !/[A-Za-z]/.test(left.expression.replace(/sqrt|pi|e/g,""))) {
                    const rounded=await calculate(left.expression,decimalPlaces,true);
                    if(await calculate(`(${rounded})-(${right.expression})`,undefined,true)==="0") matches.add(field.options[index]);
                }
                else if(left.relation) {
                    const ratio=await calculate(`(${left.expression})/(${right.expression})`,undefined,true);
                    if(/^[+-]?\d+(?:\.\d+)?(?:\/\d+)?$/.test(ratio) && !/^[-+]?0(?:\.0*)?(?:\/\d+)?$/.test(ratio) &&
                        (["=","!="].includes(left.relation) || !ratio.startsWith("-"))) matches.add(field.options[index]);
                }
            } catch { /* No verified equality for this option. */ }
        }
    }
    if(matches.size===1) return [...matches][0];
    if(matches.size===0 && !(/^[a-z]$/i.test(normalized) && labels.some(label=>/^[a-z]$/i.test(plainText(label)))))
        return explicitOption(field,written);
}
