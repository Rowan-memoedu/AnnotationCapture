import { encryptRecognitionDiagnostic } from "./diagnostic-encryption";
import { recognitionRequest } from "../main/formulaOutput";

const recent = [];
const listeners = new Set();
const limit = 20;
function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes=crypto.getRandomValues(new Uint8Array(16));
    bytes[6]=(bytes[6]&15)|64;
    bytes[8]=(bytes[8]&63)|128;
    const value=Array.from(bytes,byte=>byte.toString(16).padStart(2,"0")).join("");
    return `${value.slice(0,8)}-${value.slice(8,12)}-${value.slice(12,16)}-${value.slice(16,20)}-${value.slice(20)}`;
}

function notify() {
    for (const listener of listeners) listener();
}

async function imageData(png) {
    if (typeof png === "string") return png;
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(png);
    });
}

// The selection is the actual confirmed OCR input. Never read the page, the
// visible preview, the full board, or the question/field binding for reports.
export function recognitionLog(selection, intent) {
    return {id:uuid(), at:new Date().toISOString(), intent,
        scope:selection.scope, format:selection.format, decimalPlaces:selection.decimalPlaces,
        backgroundIncluded:selection.screen === true, png:selection.png, reads:[]};
}

function resultData(value) {
    if (!value) return undefined;
    const output = Object.fromEntries(["text", "latex", "answer", "status", "content", "type", "warning", "feedback", "review", "calculationSource"]
        .filter(name => typeof value[name] === "string" || typeof value[name] === "boolean")
        .map(name => [name, value[name]]));
    for (const name of ["ink","readings","parts","formulas","sourceFormulas","calculatorParts"])
        if (Array.isArray(value[name])) output[name]=value[name].filter(item=>typeof item==="string");
    if (Array.isArray(value.answers)) output.answers=value.answers.filter(item=>item && typeof item.value==="string")
        .map(({id,value,calculation})=>({id:typeof id==="string"?id:undefined,value,calculation:typeof calculation==="string"?calculation:undefined}));
    if (value.review && typeof value.review==="object") output.review=resultData(value.review);
    return output;
}

export async function recognitionDiagnostic(record, id, mode, {image=true, result=true} = {}) {
    if (mode !== "feedback") throw Error("Recognition logs require manual feedback");
    const {png, reads, output, source, scope, intent, format, decimalPlaces, elapsedMs, outcome, backgroundIncluded} = record;
    // A context-aware MA result can echo the printed question or an option
    // even when its input image contains only ink. Require the same explicit
    // background/image authorization for those result fields.
    result = result && (!record.protectedContent || (backgroundIncluded && image));
    const input=reads[0]?.png || png;
    const body = image ? {png:await imageData(input), ...recognitionRequest(format), formulaMode:"shared"} : undefined;
    return {schema:1, id, at:record.at, category:"recognition", event:"recognize", version:record.version,
        payload:{source, scope, intent, format, decimalPlaces, elapsedMs, outcome, backgroundIncluded, mode, recognitionId:record.id,
            ...(body ? {input:JSON.stringify(body)} : {}),
            ...(image && input!==png ? {selectionImage:await imageData(png)} : {}),
            ...(result && output ? {output:JSON.stringify(output)} : {}),
            reads:await Promise.all(reads.map(async read => ({elapsedMs:read.elapsedMs, outcome:read.outcome,
                ...(image ? {png:await imageData(read.png), ...(read.reviewPng ? {reviewPng:await imageData(read.reviewPng)} : {})} : {}),
                ...(result && read.output ? {output:read.output} : {})})))}};
}

export function recognitionFeedback({header, container, local, identity, upload, source, version, reveal, protectedContent=false,
    encrypt=encryptRecognitionDiagnostic}) {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "inkFeedbackButton";
    trigger.textContent = "!";
    trigger.hidden = true;
    header.append(trigger);
    let owner, dialog;
    const records = () => recent.filter(record => record.owner === owner);
    const update = () => {
        const title = local("反馈识别错误", "Report recognition problem");
        if(trigger.title!==title) trigger.title=title;
        if(trigger.getAttribute("aria-label")!==title) trigger.setAttribute("aria-label",title);
        if(trigger.hidden===!!records().length) trigger.hidden=!records().length;
    };
    listeners.add(update);
    async function refresh() {
        const state = await identity();
        if (owner !== state.owner) {
            dialog?.close();
            owner = state.owner;
        }
        update();
        return state;
    }
    async function send(record, choices, cache) {
        const state = await identity();
        if (state.owner !== record.owner || !state.owner) return false;
        cache.id ??= uuid();
        cache.envelope ??= await encrypt(await recognitionDiagnostic(record, cache.id, "feedback", choices));
        const current = await identity();
        if (current.owner !== record.owner) return false;
        const receipt = await upload({id:cache.id, envelope:cache.envelope, automatic:false, owner:record.owner});
        if (receipt?.id !== cache.id) throw Error(local("上传回执不匹配", "Upload receipt mismatch"));
        return true;
    }
    function begin(selection, intent) {
        const state = refresh().catch(() => ({}));
        const record = recognitionLog(selection, intent);
        record.protectedContent = protectedContent;
        const retainResult = !protectedContent || record.backgroundIncluded;
        const started = performance.now();
        const trace = {
            async read(png, execute, reviewPng) {
                const start = performance.now();
                try {
                    const value = await execute();
                    record.reads.push({png, reviewPng, elapsedMs:Math.round(performance.now()-start), outcome:"ready", output:retainResult?resultData(value):undefined});
                    return value;
                } catch (error) {
                    record.reads.push({png, reviewPng, elapsedMs:Math.round(performance.now()-start), outcome:"error"});
                    throw error;
                }
            },
            finish(output, outcome) {
                const elapsedMs = Math.round(performance.now()-started);
                void state.then(current => {
                    if (!current.owner) return;
                    Object.assign(record, {owner:current.owner, source, version, output:retainResult?resultData(output):undefined, outcome, elapsedMs});
                    recent.unshift(record);
                    if (recent.length > limit) recent.pop();
                    notify();
                    if (owner === current.owner) reveal();
                });
            },
        };
        return trace;
    }
    trigger.addEventListener("click", async event => {
        if (!event.isTrusted || dialog?.open) return;
        await refresh().catch(() => {});
        const available = records();
        if (!available.length) return;
        dialog = document.createElement("dialog");
        dialog.className = "inkFeedbackDialog";
        const add = (parent, tag, text) => {
            const item = document.createElement(tag);
            if (text) item.textContent = text;
            parent.append(item);
            return item;
        };
        const heading = add(dialog, "h2", local("反馈识别错误", "Report recognition problem"));
        dialog.setAttribute("aria-label", heading.textContent);
        const describe = record => local(record.intent === "submit" ? "提交" : "识别", record.intent === "submit" ? "Submit" : "Recognize") +
            " · " + new Date(record.at).toLocaleTimeString() + " · " + (record.backgroundIncluded
                ? local("包含选中的网页背景", "Selected page background included") : local("仅笔迹", "Ink only"));
        add(dialog, "p", local("请选择本次要发送的识别记录。仅主动确认后加密发送所选内容。", "Choose the recognition records to send. Selected content is encrypted and sent only after you confirm."));
        add(dialog, "p", describe(available[0]));
        const details = add(dialog, "div");
        details.className = "inkFeedbackDetails";
        details.hidden = !protectedContent;
        const checkbox = (parent, name, checked) => {
            const label = add(parent, "label");
            const input = add(label, "input");
            input.type = "checkbox";
            input.checked = checked;
            label.append(name);
            return input;
        };
        const image = checkbox(details, local("识别图片（按当次背景选择）", "Recognition images (as originally selected)"), !protectedContent);
        const result = checkbox(details, local("识别结果", "Recognition results"), !protectedContent);
        if(protectedContent) add(details,"p",local("仅笔迹识别不会附带可能关联题面的识别结果。若纳入网页背景，需同时选择图片和结果才发送结果。", "Ink-only reports omit results that may contain question content. With page background, both image and result must be selected to send results."));
        add(details, "strong", local("选择识别记录", "Choose recognition records"));
        const selected = available.map((record, i) => {
            const input=checkbox(details, describe(record), i === 0);
            if (protectedContent) {
                const preview=add(details,"details");
                add(preview,"summary",local("预览识别图片", "Preview recognition images"));
                preview.addEventListener("toggle", async () => {
                    if (!preview.open || preview.querySelector("img")) return;
                    const images=[record.png,...record.reads.flatMap(read=>[read.png,read.reviewPng])].filter(Boolean);
                    for(const png of new Set(images)) {
                        const picture=add(preview,"img");
                        picture.alt=local("当次识别选区", "Recognition selection");
                        picture.style.maxWidth="100%";
                        picture.style.maxHeight="25vh";
                        picture.src=await imageData(png);
                    }
                });
            }
            return {record,input,caches:new Map()};
        });
        const status = add(dialog, "output");
        status.setAttribute("role", "status");
        const controls = add(dialog, "div");
        controls.className = "inkFeedbackControls";
        const close = add(controls, "button", local("关闭", "Close"));
        const more = add(controls, "button", local("更多", "More"));
        const submit = add(controls, "button", local("确定提交", "Send report"));
        submit.className = "primary";
        close.onclick = () => dialog.close();
        more.onclick = () => { details.hidden = !details.hidden; more.textContent = details.hidden ? local("更多", "More") : local("收起", "Less"); };
        let sending = false;
        dialog.addEventListener("cancel", event => { if (sending) event.preventDefault(); });
        submit.onclick = async event => {
            if (sending || !event.isTrusted) return;
            const chosen = selected.filter(item => item.input.checked);
            if (!chosen.length) { status.textContent = local("请选择至少一条记录", "Select at least one record"); return; }
            const choices = {image:image.checked, result:result.checked};
            const cacheKey = JSON.stringify(choices);
            sending = true;
            for (const button of controls.children) button.disabled = true;
            for (const input of details.querySelectorAll("input")) input.disabled = true;
            status.textContent = local("正在上传…", "Uploading…");
            try {
                for (const item of chosen) {
                    if (!item.caches.has(cacheKey)) item.caches.set(cacheKey, {});
                    const cache = item.caches.get(cacheKey);
                    if (!cache.sent) cache.sent = await send(item.record, choices, cache);
                    if (!cache.sent) throw Error(local("请登录原账号后重试", "Sign into the original account and retry"));
                }
                status.textContent = local("反馈已提交", "Report sent");
                submit.hidden = more.hidden = true;
            } catch {
                status.textContent = local("上传未完成，可重试。已成功的记录不会重复上传。", "Upload incomplete. Retry; completed records will not be resent.");
            } finally {
                sending = false;
                for (const button of controls.children) button.disabled = false;
                for (const input of details.querySelectorAll("input")) input.disabled = false;
            }
        };
        container.append(dialog);
        const popup=dialog;
        popup.addEventListener("close", () => {
            popup.remove();
            if (dialog===popup) dialog=undefined;
            trigger.focus({preventScroll:true});
        }, {once:true});
        dialog.showModal();
    });
    void refresh().catch(() => {});
    return {begin, refresh, dispose:() => { listeners.delete(update); dialog?.close(); }};
}
