// Personal OCR only transcribes ink. The existing calculator proves supported
// equivalences locally, without sending a learner's answer to the managed API.
const commands=new Set(["frac","dfrac","tfrac","sqrt","left","right","cdot","times","div","pi","sin","cos","tan","ln","log","pm","le","leq","ge","geq","neq","text","mathrm"]);
const normalize=value=>value.trim().replace(/^\$+|\$+$/g,"").replace(/\s+/g," ").trim();
const plainText=value=>normalize(value).replace(/^\\(?:text|mathrm)\{([^{}]*)\}$/,"$1");

function mathSource(value) {
    const source=normalize(value).replace(/\\(?:left|right)\b/g,"")
        .replace(/\\(?:bigg|Bigg|big|Big)[lrm]?(?=\s*[()[\]])/g,"");
    if(!source || source.length>400 || [...source.matchAll(/\\([a-z]+)/gi)].some(match=>!commands.has(match[1]))) return;
    const bare=source.replace(/\\[a-z]+/gi,"").replace(/[A-Za-z]{2,}/g,word=>["pi","sin","cos","tan","log","ln","sqrt"].includes(word)?"":word);
    if(/[A-Za-z]{2,}/.test(bare) || !/^[\p{L}\d\s.+*/^%±−<>=≤≥(){}\[\]\-]+$/u.test(bare) || /\\(?:text|mathrm)\b/.test(source)) return;
    const variable=/[A-Za-zα-ωΑ-Ω]/u.test(bare.replace(/\be\b/g,""));
    // Avoid domain-changing simplifications when the handwritten symbolic
    // form has denominators, radicals, restricted functions or negative powers.
    const restricted=variable && /\/|\\(?:[dt]?frac|sqrt|(?:ln|log|tan))\b|\^\s*\{?\s*-/.test(source);
    return {source,restricted};
}

const relationPattern=/(<=|>=|!=|=|<|>|≤|≥|\\(?:leq?|geq?|neq)\b)/;
export async function matchPersonalChoice(field,transcription,calculate,explicitOption,decimalPlaces) {
    const {ink,marked,conditions=[]}=transcription;
    const entries=marked?[marked]:ink;
    if(entries.length!==1) return;
    const written=entries[0], normalized=plainText(written);
    const labels=field.optionLabels;
    if(!Array.isArray(labels) || labels.length!==field.options.length) return explicitOption(field,written);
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
            return {expression:`(${nerdamer.convertFromLaTeX(reverse?r:l).text()})-(${nerdamer.convertFromLaTeX(reverse?l:r).text()})`,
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
                const difference=await calculate(`(${left.expression})-(${right.expression})`,undefined,true);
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
