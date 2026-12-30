import {statementTextChoices} from "./statement-choice.js";

// Personal OCR only transcribes ink. The existing calculator proves supported
// equivalences locally, without sending a learner's answer to the managed API.
const commands=new Set(["frac","dfrac","tfrac","sqrt","left","right","cdot","times","div","pi","sin","cos","tan","ln","log","pm","le","leq","ge","geq","neq","text","mathrm"]);
const normalize=value=>value.trim().replace(/^\$+|\$+$/g,"").replace(/\s+/g," ").trim();
const plainText=value=>normalize(value).replace(/^\\(?:text|mathrm)\{([^{}]*)\}$/,"$1");

function mathSource(value) {
    const source=normalize(value).replace(/π/g,"\\pi").replace(/\\(?:left|right)\b/g,"")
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
    const wrapper=/^(.+?)\s*\\(?:mathrm|text|textrm)\s*\{\s*([A-Za-z]+)\s*\}\s*(\^\s*(?:\{[23]\}|[23])|[²³])?$/.exec(text);
    const match=wrapper || /^(.+?)(?:\s+|\\[,;:! ]\s*|\\(?:quad|qquad)\s+|~)([A-Za-z]+)\s*(\^\s*(?:\{[23]\}|[23])|[²³])?$/.exec(text);
    if(!match) return;
    if(label && !wrapper && match[2].length===1) return;
    const number=match[1].replace(/(?:\s|~|\\[,;:! ]|\\(?:quad|qquad))*$/g,"");
    let unit=lengthUnits.get(match[2].toLowerCase());
    if(unit && match[3]) unit+=/[2²]/.test(match[3])?"^2":"^3";
    if(unit && unitlessMath(number)) return {number,unit};
}
export function choiceHasUnits(labels=[]) {return labels.some(label=>!!choiceUnit(label,true));}

function functionRhsLabels(labels) {
    const parsed=labels.map(label=>/^([A-Za-z])\s*\(\s*([A-Za-z])\s*\)\s*=\s*(.+)$/.exec(normalize(label).replace(/\\(?:left|right)\b/g,"")));
    if(parsed.some(match=>!match)||new Set(parsed.map(match=>match[1]+"("+match[2]+")")).size!==1) return;
    return parsed.map(match=>`$${match[3]}$`);
}

const numericPattern="[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)";
function decimalPair(text) {
    const match=/^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text);
    if(!match || !match[2]&&!match[3] || (match[2]+(match[3]||"")).length>50) return;
    const fraction=match[3]||"";
    return [BigInt((match[1]==="-"?"-":"")+(match[2]||"0")+fraction),10n**BigInt(fraction.length)];
}
function numericKey(value) {
    const text=normalize(value).replace(/^\+/,"").replace(/\\(?:dfrac|tfrac)(?![A-Za-z])/g,"\\frac");
    const single=decimalPair(text);
    if(single) return single;
    const fraction=new RegExp(`^([+-]?)\\\\frac\\s*\\{(${numericPattern})\\}\\s*\\{(${numericPattern})\\}$`).exec(text);
    const plain=new RegExp(`^(${numericPattern})\\s*/\\s*(${numericPattern})$`).exec(text);
    if(!fraction&&!plain) return;
    const numerator=decimalPair(fraction?fraction[2]:plain[1]),denominator=decimalPair(fraction?fraction[3]:plain[2]);
    if(!numerator||!denominator||denominator[0]===0n) return;
    return [(fraction?.[1]==="-"?-1n:1n)*numerator[0]*denominator[1],numerator[1]*denominator[0]];
}
const sameNumber=(left,right)=>left[0]*right[1]===right[0]*left[1];
function powerExponent(value) {
    let text=normalize(value),exponent=numericKey(text);
    while(!exponent&&text.startsWith("(")&&text.endsWith(")")) {
        text=text.slice(1,-1).trim();
        exponent=numericKey(text);
    }
    return exponent;
}
function powerFeature(value) {
    const label=normalize(value).replace(/\\(?:left|right)\b/g,"");
    const match=/^(?:([A-Za-z])\s*=\s*)?([A-Za-z])\s*\^\s*(?:\{(.+)\}|\((.+)\)|([0-9]))$/.exec(label);
    if(!match) return;
    const exponent=powerExponent(match[3]??match[4]??match[5]);
    if(exponent) return {lhs:match[1],base:match[2],exponent};
}
function powerChoices(field,written) {
    const powers=field.optionLabels.map(powerFeature);
    if(!powers.every(Boolean)) return;
    const {lhs,base}=powers[0];
    if(!powers.every(power=>power.lhs===lhs&&power.base===base)) return;
    let wanted=powerExponent(written);
    if(!wanted) {
        const power=powerFeature(written);
        if(!power) return;
        if(power.base!==base||power.lhs!==undefined&&power.lhs!==lhs) return [];
        wanted=power.exponent;
    }
    return powers.flatMap((power,index)=>sameNumber(wanted,power.exponent)?[field.options[index]]:[]);
}
function additiveTerms(label) {
    const math=mathSource(label);
    if(!math||relationPattern.test(math.source)) return;
    const text=math.source.replace(/\s/g,"");
    let depth=0,start=0;const terms=[];
    for(let i=0;i<text.length;i++) {
        const char=text[i];
        if(["(","[","{"].includes(char)) depth++;
        else if(")]}".includes(char)) depth--;
        else if(!depth&&i&&"+-".includes(char)&&!"+-*/^(".includes(text[i-1])) {terms.push(text.slice(start,i));start=i;}
    }
    terms.push(text.slice(start));
    return terms.length>1?terms:undefined;
}
function numericFrame(label) {
    if(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:\s+[A-Za-z]|[mM])$/.test(normalize(label))) return;
    const math=mathSource(label);
    if(!math||relationPattern.test(math.source)) return;
    const source=math.source.replace(/\s/g,"");
    const literal=/(?<![\d.])[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?![\d.])/g;
    const values=[...source.matchAll(literal)].map(match=>numericKey(match[0]));
    if(values.every(Boolean)) return {structure:source.replace(literal,"#"),values};
}
function collectionMembers(label) {
    const text=normalize(label).replace(/\\(?:left|right)\b/g,"");
    const bounds=text.startsWith("\\{")&&text.endsWith("\\}")?["set",2]:text.startsWith("(")&&text.endsWith(")")?["tuple",1]:text.startsWith("[")&&text.endsWith("]")?["list",1]:null;
    if(!bounds) return;
    const [kind,offset]=bounds,body=text.slice(offset,-offset);
    if(/[()[\]]/.test(body)) return;
    const members=body.split(",").map(numericKey);
    if(members.length<2||members.some(value=>!value)) return;
    return {kind,members};
}

function tokens(value) {
    if(/^\s*\$/.test(value)&&!/^\\text\{[^{}]+\}$/.test(normalize(value))) return [];
    const text=plainText(value);
    if(/\d\s+[A-Za-z]$/.test(text)||!/^[A-Za-z0-9]+(?:[ ,'-]+[A-Za-z0-9]+)*$/.test(text)) return [];
    return text.toLowerCase().match(/[a-z0-9]+/g);
}
function uniqueFeature(field,written) {
    const labels=field.optionLabels;
    const statements=statementTextChoices(field,written);
    if(statements) return statements;
    const wanted=numericKey(written);
    if(wanted) {
        const collections=labels.map(collectionMembers);
        if(collections.every(Boolean)&&new Set(collections.map(value=>value.kind)).size===1)
            return collections.flatMap((value,index)=>value.members.some(member=>sameNumber(wanted,member))?[field.options[index]]:[]);
        const terms=labels.map(additiveTerms);
        if(terms.every(Boolean)&&new Set(terms.map(value=>value.length)).size===1) {
            const varying=terms[0].flatMap((_,index)=>new Set(terms.map(value=>value[index])).size>1?[index]:[]);
            if(varying.length===1) {
                const values=terms.map(value=>numericKey(value[varying[0]]));
                const common=terms[0].flatMap((term,index)=>index===varying[0]?[]:[numericFrame(term)]);
                if(values.every(Boolean)&&common.every(frame=>frame&&!frame.values.some(value=>sameNumber(wanted,value))))
                    return values.flatMap((value,index)=>sameNumber(wanted,value)?[field.options[index]]:[]);
            }
        }
        const frames=labels.map(numericFrame);
        if(frames.every(Boolean)&&new Set(frames.map(frame=>frame.structure)).size===1) {
            const columns=frames[0].values.map((_,index)=>frames.map(frame=>frame.values[index]));
            const varying=columns.flatMap((column,index)=>column.some(value=>!sameNumber(value,column[0]))?[index]:[]);
            if(varying.length===1&&columns.every((column,index)=>index===varying[0]||!column.some(value=>sameNumber(wanted,value))))
                return frames.flatMap((frame,index)=>sameNumber(wanted,frame.values[varying[0]])?[field.options[index]]:[]);
        }
    }
    const words=tokens(written),options=labels.map(tokens);
    if(!words.length||options.some(value=>!value.length)||new Set(options.map(value=>value[0])).size!==1&&new Set(options.map(value=>value.at(-1))).size!==1) return [];
    const negation=new Set(["not","never","no","without","except","neither"]);
    const matches=options.flatMap((value,index)=>value.some((_,offset)=>words.every((word,i)=>word===value[offset+i]))?[index]:[]);
    return matches.some(index=>options[index].some(word=>negation.has(word)&&!words.includes(word)))?[]:matches.map(index=>field.options[index]);
}

export async function matchPersonalChoice(field,transcription,calculate,explicitOption,decimalPlaces) {
    const {ink,marked,conditions=[]}=transcription;
    const entries=marked?[marked]:ink;
    if(entries.length!==1) return;
    const written=entries[0], normalized=plainText(written);
    const labels=field.optionLabels;
    if(!Array.isArray(labels) || labels.length!==field.options.length) return explicitOption(field,written);
    if(!conditions.length) {
        const powers=powerChoices(field,written);
        if(powers) return powers.length===1?powers[0]:undefined;
    }
    const functions=!conditions.length&&!relationPattern.test(normalized)?functionRhsLabels(labels):null;
    if(functions) return matchPersonalChoice({...field,optionLabels:functions},transcription,calculate,explicitOption,decimalPlaces);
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
    const explicitPower=!conditions.length && powerFeature(written);
    if(explicitPower) for(const [index,label] of labels.entries()) {
        const power=powerFeature(label);
        if(power && power.lhs===explicitPower.lhs && power.base===explicitPower.base && sameNumber(power.exponent,explicitPower.exponent))
            matches.add(field.options[index]);
    }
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
    if(!matches.size&&!conditions.length) {
        const features=uniqueFeature(field,written);
        if(features.length) return features.length===1?features[0]:undefined;
    }
    if(matches.size===0 && !(/^[a-z]$/i.test(normalized) && labels.some(label=>/^[a-z]$/i.test(plainText(label)))))
        return explicitOption(field,written);
}

export function caseOnlyChoiceAlternative(field,value) {
    const labels=field.optionLabels || [];
    const selected=labels[field.options.indexOf(value)];
    if(!selected) return false;
    const text=normalize(selected).replace(/\s/g,"");
    const power=powerFeature(selected);
    return labels.some(label=>{
        const other=normalize(label).replace(/\s/g,"");
        if(other!==text && other.toLowerCase()===text.toLowerCase()) return true;
        const alternative=powerFeature(label);
        return power && alternative && sameNumber(power.exponent,alternative.exponent) &&
            (power.base!==alternative.base || power.lhs!==alternative.lhs) &&
            power.base.toLowerCase()===alternative.base.toLowerCase() &&
            power.lhs?.toLowerCase()===alternative.lhs?.toLowerCase();
    });
}
