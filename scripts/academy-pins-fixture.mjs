// Run in the extension's isolated world. The worker, field binding, DOM
// write and readback are the packaged implementations; only OCR is supplied.
import { rpc } from "../src/browser/editor";
import { pinnedAnswers, writeAnswers } from "../src/browser/recognition";
import { recognitionCard, resultRack } from "../src/browser/tool-strip";

(async () => {
    const {page} = await rpc("context");
    const {identity} = await rpc("begin", {page, offerFill:true});
    if (!identity) throw Error("Expected a three-field lesson");
    const formulas = ["7", "5", "9"];
    const card = await recognitionCard({latex:formulas.join("\n"), formulas}, "latex");
    card.identity = identity;
    const panel = document.querySelector("main");
    const fill = async index => {
        try {
            const op = await pinnedAnswers(page,card,"",index);
            const count = await writeAnswers(op,op.text,false);
            panel.dataset.result = "filled-" + count;
        } catch (error) { panel.dataset.result = error.message; }
    };
    resultRack(panel).pin({...card,fill:()=>fill(),fillPart:fill});
})().catch(error => { document.querySelector("main").dataset.result = error.message; });
