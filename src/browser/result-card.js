import {applyRecognition, recognitionRequest} from "../main/formulaOutput";
import {normalizeRecognition, unwrapLatex} from "../main/formulaProvider";
import {mathAcademyRecognitionParts} from "../main/mathAcademy";
import {renderResultPart} from "../renderer/annotation/renderResultPart";

export {recognitionRequest};

// Neither host interprets a comma or a line break as a result boundary.
// Use the capture pipeline for conversion, calculation and partial failures.
export async function recognitionCard(value, format, calculate, decimals, academyStudy=false) {
    const {outputFormat, multipleFormulas}=recognitionRequest(format);
    const input={...value,latex:value.latex ?? value.answer};
    if(typeof input.latex!=="string") throw Error("识别服务返回无效数据");
    // Older responses did not include detectedType for plain automatic text.
    if(format==="auto" && !input.detectedType)
        input.detectedType=/^\s*(?:\$|\\[([])/.test(input.latex)?"formula":"text";
    const normalized=normalizeRecognition(input,outputFormat,multipleFormulas);
    if(!normalized.formulas && format==="mathAcademy") {
        try { normalized.formulas=mathAcademyRecognitionParts(input.latex).parts; }
        catch { /* Preserve the original for manual review. */ }
    }
    const output={outputFormat:format,academyStudy};
    const ok=await applyRecognition(output,{...normalized,detectedType:input.detectedType,
        calculatorSupported:input.calculatorSupported},format==="calculatorDecimal"?decimals:undefined,calculate);
    const displayParts=output.displayParts;
    // Keep the calculator input separate from the rendered MA LaTeX.
    const calculationSource=format.startsWith("calculator") && displayParts.length===1
        ? normalized.calculatorParts?.[0] ?? (normalized.calculatorSupported===false
            ? undefined : normalized.formulas?.[0] || normalized.latex) : undefined;
    return {text:output.latex,displayParts,parts:displayParts.map(part=>part.text),calculationSource,outputFormat:format,
        warning:ok?undefined:output.message,review:!ok,
        ...(normalized.recognitionWarning && normalized.sourceFormulas?{sourceReadings:normalized.sourceFormulas}:{})};
}

function inlineParts(text) {
    const tokens=[];
    let pos=0;
    // Plain text around inline formulas remains selectable and never becomes HTML.
    for(const match of text.matchAll(/(?<!\\)(\$\$[\s\S]+?\$\$|\$[^$\n]+\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])/g)) {
        if(tokens.length>=24) return [{text}];
        if(match.index>pos) tokens.push({text:text.slice(pos,match.index)});
        tokens.push({text:match[0],latex:unwrapLatex(match[0])});
        pos=match.index+match[0].length;
    }
    if(pos<text.length) tokens.push({text:text.slice(pos)});
    return tokens;
}

export function resultPreview(part, typeset, translate) {
    const preview=document.createElement("span");
    preview.className="inkPreview";
    const pieces=part.latex || !typeset ? [part] : inlineParts(part.text);
    for (const piece of pieces) {
        const entry=document.createElement("span");
        preview.append(entry);
        if(!typeset) entry.textContent=piece.text;
        else renderResultPart(entry,piece,typeset,translate);
    }
    return preview;
}
