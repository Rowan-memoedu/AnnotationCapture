import { button } from "dkh-ui";
import type { FormulaFont } from "../../../lib/annotation";
import { invoke } from "../../../lib/annotationIpc";
import { t } from "../../../lib/translate/translate";
import { derivationRows, type InkBox, unionBox } from "./derivationRows";
import type { DrawingCanvas } from "./drawingCanvas";
import {
    formulaColor,
    formulaInkPng,
    type InkObject,
    renderFormulaGroup,
} from "./formulaGraphics";
import { isWhiteboard } from "./whiteboard";

function contains(outer: InkBox, inner: InkBox) {
    return (
        inner.left >= outer.left &&
        inner.top >= outer.top &&
        inner.left + inner.width <= outer.left + outer.width &&
        inner.top + inner.height <= outer.top + outer.height
    );
}

export function installDerivationPreview(
    canvas: DrawingCanvas,
    actions: HTMLElement,
    status: HTMLElement,
    font: () => FormulaFont,
    area: () => InkBox,
    beforeWrite: () => void,
    history: () => void,
) {
    const hint = t("在上一行等式下方写出下一行开头，点按预览补全");
    const reading = t("正在读取两行公式…");
    const acceptLabel = t("点按写入补全");
    const toggle = button(t("推导补全")).el;
    toggle.id = "ac-derivation-toggle";
    toggle.className = "ac-button";
    toggle.title = hint;
    const enabled = () => toggle.getAttribute("aria-pressed") === "true";
    toggle.setAttribute(
        "aria-pressed",
        String(localStorage.getItem("ac-derivation-enabled") === "true"),
    );
    actions.append(toggle);
    const preview = button("").el;
    preview.id = "ac-derivation-preview";
    preview.hidden = true;
    preview.title = acceptLabel;
    canvas.upperCanvasEl.after(preview);
    let revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: string | undefined;
    let candidate: { group: InkObject; valid: () => boolean } | undefined;
    let tap: { id: number; x: number; y: number } | undefined;

    function cancel() {
        revision++;
        clearTimeout(timer);
        if (request) void invoke("inkCancel", request);
        request = undefined;
        candidate = undefined;
        tap = undefined;
        preview.hidden = true;
        preview.replaceChildren();
        if (
            status.textContent === reading ||
            status.textContent === acceptLabel
        )
            status.textContent = "";
    }
    toggle.onclick = () => {
        const value = !enabled();
        cancel();
        toggle.setAttribute("aria-pressed", String(value));
        localStorage.setItem("ac-derivation-enabled", String(value));
        status.textContent = value ? hint : "";
    };
    canvas.on("object:removed", cancel);
    canvas.on("object:modified", cancel);
    canvas.on("object:added", () => {
        if (!canvas.hasStroke) cancel();
    });

    function accept(path?: InkObject) {
        const chosen = candidate;
        if (!chosen?.valid()) {
            cancel();
            return false;
        }
        cancel();
        beforeWrite();
        if (path) canvas.remove(path);
        canvas.add(chosen.group);
        canvas.requestRenderAll();
        history();
        status.textContent = t("已补全，可撤销");
        return true;
    }
    preview.onclick = () => {
        if (!canvas.hasStroke) accept();
    };
    // The preview lets pointer events through. A drag beginning on a suggested glyph
    // therefore remains an ordinary brush stroke; only a stationary tap accepts it.
    function penDown(event: PointerEvent) {
        const r = preview.getBoundingClientRect();
        if (
            candidate &&
            event.clientX >= r.left &&
            event.clientX <= r.right &&
            event.clientY >= r.top &&
            event.clientY <= r.bottom
        ) {
            tap = { id: event.pointerId, x: event.clientX, y: event.clientY };
        } else cancel();
    }
    function moved(event: PointerEvent) {
        if (
            tap?.id === event.pointerId &&
            Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 5
        )
            cancel();
    }
    document.addEventListener("pointermove", moved, true);
    document.addEventListener(
        "pointerup",
        (event) => {
            moved(event);
            const contact = tap;
            if (contact?.id === event.pointerId)
                queueMicrotask(() => {
                    if (tap === contact && !canvas.hasStroke) accept();
                });
        },
        true,
    );
    document.addEventListener("pointercancel", cancel, true);
    window.addEventListener("blur", cancel);

    async function suggest(latest: InkObject, stamp: number) {
        const items = (canvas.getObjects() as InkObject[]).filter(
            (o) =>
                !isWhiteboard(o) &&
                !("形状" in o && o.形状) &&
                (o.acFormula || o.type.toLowerCase() === "path"),
        );
        const rows = derivationRows(items, latest);
        if (
            !rows ||
            !contains(area(), rows.previous.box) ||
            !contains(area(), rows.current.box)
        )
            return;
        const fingerprint = (objects: InkObject[]) =>
            JSON.stringify(objects.map((o) => o.toObject()));
        const source = rows.previous,
            prefix = rows.current;
        const sourceKey = fingerprint(source.objects),
            prefixKey = fingerprint(prefix.objects);
        const valid = () =>
            stamp === revision &&
            contains(area(), source.box) &&
            contains(area(), prefix.box) &&
            fingerprint(source.objects) === sourceKey &&
            fingerprint(prefix.objects) === prefixKey;
        const id = crypto.randomUUID();
        status.textContent = reading;
        try {
            const png = await formulaInkPng(
                canvas,
                [...source.objects, ...prefix.objects],
                unionBox(source.box, prefix.box),
            );
            if (stamp !== revision) return;
            request = id;
            const pair = await invoke("inkRecognize", id, png, "derivation");
            if (request === id) request = undefined;
            const written = pair.prefixLatex;
            if (!valid() || !written) return;
            const previous =
                (source.objects.length === 1 &&
                    source.objects[0].acFormula?.latex) ||
                pair.latex;
            const suffix = await invoke("derivationSuffix", previous, written);
            if (!suffix || !valid()) return;
            const color = formulaColor(latest);
            const chosenFont = font();
            const { group, baseline } = await renderFormulaGroup(
                canvas,
                suffix,
                chosenFont,
                color,
            );
            if (!valid() || canvas.hasStroke) return;
            const b = prefix.box;
            const em = Math.max(12, b.height * 1.25);
            const left = b.left + b.width + Math.max(4, em * 0.12);
            const available = area();
            const scale = Math.min(
                em / 1000,
                (available.left + available.width - left) / group.width,
            );
            if (scale < em / 1500) return;
            const rightEdge = b.left + b.width;
            const lastSign = prefix.objects
                .map((o) => o.getBoundingRect())
                .filter(
                    (box) =>
                        rightEdge - (box.left + box.width / 2) <=
                        Math.min(b.width * 0.42, em * 0.65),
                )
                .reduce<InkBox | undefined>(
                    (bounds, box) => (bounds ? unionBox(bounds, box) : box),
                    undefined,
                );
            const axis =
                lastSign && /[+=-]\s*$/.test(written)
                    ? lastSign.top + lastSign.height / 2
                    : b.top + b.height * 0.52;
            const top = axis - (baseline - 250) * scale;
            group.set({
                originX: "left",
                originY: "top",
                left,
                top,
                scaleX: scale,
                scaleY: scale,
            });
            group.setCoords();
            if (!contains(available, group.getBoundingRect())) return;
            group.acFormula = {
                latex: suffix,
                font: chosenFont,
                color,
                source: [],
            };
            const bounds = group.getBoundingRect();
            Object.assign(preview.style, {
                left: `${bounds.left}px`,
                top: `${bounds.top}px`,
                width: `${bounds.width}px`,
                height: `${bounds.height}px`,
            });
            preview.replaceChildren(group.toCanvasElement());
            preview.setAttribute("aria-label", `${acceptLabel} ${suffix}`);
            candidate = { group, valid };
            preview.hidden = false;
            status.textContent = acceptLabel;
        } catch (error) {
            if (stamp === revision) {
                cancel();
                status.textContent = `${t("推导补全暂不可用")} · ${error instanceof Error ? error.message : String(error)}`;
            }
        } finally {
            if (request === id) request = undefined;
            if (stamp === revision && status.textContent === reading)
                status.textContent = "";
        }
    }
    function schedule(latest: InkObject) {
        cancel();
        if (!enabled()) return;
        const stamp = revision;
        timer = setTimeout(() => {
            if (!canvas.hasStroke) void suggest(latest, stamp);
        }, 900);
    }
    return {
        enabled,
        hint,
        schedule,
        cancel,
        penDown,
        acceptTap: (path: InkObject) => !!tap && accept(path),
    };
}
