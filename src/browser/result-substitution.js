import {assignableVariable, normalizeVariableName, expressionExtensions} from "../../scripts/build-inputs/calculator/calculator-policy.js";

// Use the same identifier rules as the calculator. Match complete numeric
// tokens so that the e in scientific notation is never treated as a variable.
const tokens=/\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|[\p{L}][\p{L}\p{M}\p{Nd}_₀-₉]*/gu;
const operators=new Set(["sum","product","mod"]);

export function substitutionPlan(source) {
    const [formula,...conditions]=source.trim().replace(/_\{([\p{L}\p{Nd}]+)\}/gu,"_$1").split(";");
    const given=new Map(conditions.map(condition=>condition.split("=").map(part=>part.trim())));
    const expression=formula.slice(formula.indexOf("=")+1);
    // A finite sum/product's index is bound in its term and is not an input.
    // Keep it if it also occurs freely elsewhere, for example in a bound.
    const scopes=[];
    const stack=[];
    for(const match of expression.matchAll(/\b(?:sum|product)\s*\(|[(),[\]]/gu)) {
        const token=match[0], at=match.index;
        if(token.endsWith("(") || token==="[") stack.push(token.length>1?{start:at+token.length,commas:[]}:null);
        else if(token===",") stack.at(-1)?.commas.push(at);
        else {
            const scope=stack.pop();
            if(scope?.commas.length===3) {
                const [termEnd,indexEnd]=scope.commas;
                scopes.push({name:expression.slice(termEnd+1,indexEnd).trim(),start:scope.start,end:indexEnd});
            }
        }
    }
    const variables=new Set();
    for(const match of expression.matchAll(tokens)) {
        const name=normalizeVariableName(match[0]);
        if(expression[match.index-1]==="\\" || !assignableVariable(name) || operators.has(name) || expressionExtensions.has(name)
            || /^log_/.test(name) || scopes.some(scope=>scope.name===name && scope.start<=match.index && match.index<scope.end)) continue;
        variables.add(name);
    }
    return {formula,variables:[...variables],given};
}

export function substitutionExpression(plan,values) {
    const bindings=new Map(plan.given);
    for(const name of plan.variables) {
        const value=values.get(name)?.trim();
        if(!value || /[;=]/.test(value)) throw Error(name+" = ?");
        bindings.set(name,value);
    }
    // Explicitly separate a numeric coefficient from its following symbol so
    // that the existing binding expander can replace the entire identifier.
    const formula=plan.formula.replace(tokens,(token,offset,source)=>{
        if(!/^\p{L}/u.test(token)) return token;
        const name=normalizeVariableName(token);
        return /[\d.]/.test(source[offset-1] || "")?"*"+name:name;
    });
    return [formula,...[...bindings].map(([name,value])=>`${name}=${value}`)].join(";");
}
