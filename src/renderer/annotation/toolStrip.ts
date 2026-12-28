import { bindToolHover } from "./shapeTools";

// Desktop hover delay, with an explicit keyboard/touch path to the same shelf.
export function toolStrip(root: HTMLElement) {
    let current: HTMLElement | undefined, origin: HTMLButtonElement | undefined;
    let cleanup: (() => void) | undefined;
    const hide = () => {
        if (!current) return false;
        cleanup?.();
        cleanup = undefined;
        current.hidden = true;
        origin?.setAttribute("aria-expanded", "false");
        current = origin = undefined;
        return true;
    };
    function extend(
        button: HTMLButtonElement,
        pane: HTMLElement,
        click = false,
        shown?: () => () => void,
    ) {
        pane.hidden = true;
        pane.classList.add("inkShelf");
        button.setAttribute("aria-expanded", "false");
        const open = () => {
            if (
                button.disabled ||
                button.hidden ||
                current === pane ||
                (shown &&
                    (!button.getClientRects().length ||
                        !pane.querySelector(":scope > :not([hidden])")))
            )
                return;
            hide();
            current = pane;
            origin = button;
            button.setAttribute("aria-expanded", "true");
            pane.hidden = false;
            cleanup = shown?.();
        };
        bindToolHover(button, open, () => {});
        button.addEventListener("keydown", (e) => {
            if (e.key !== "ArrowRight" && e.key !== "ArrowDown") return;
            e.preventDefault();
            open();
            pane.querySelector<HTMLElement>(
                "button:enabled:not([hidden]),select:enabled:not([hidden]),input:enabled:not([hidden])",
            )?.focus({ preventScroll: true });
        });
        if (click) button.addEventListener("click", open);
        else
            button.addEventListener("pointerdown", (e) => {
                if (e.pointerType !== "touch" || current === pane) return;
                open();
                button.addEventListener(
                    "click",
                    (event) => {
                        if (
                            event instanceof PointerEvent &&
                            event.pointerType === "touch"
                        ) {
                            event.preventDefault();
                            event.stopImmediatePropagation();
                        }
                    },
                    { once: true, capture: true },
                );
            });
        return open;
    }
    root.addEventListener("inktrayhide", hide);
    root.addEventListener("keydown", (e) => {
        if (e.key !== "Escape" || !current || e.isComposing) return;
        e.stopPropagation();
        e.preventDefault();
        const button = origin;
        hide();
        button?.focus({ preventScroll: true });
    });
    root.addEventListener("pointerleave", (e) => {
        // Touch leaves on finger-up, before the button receives its click.
        if (e.pointerType === "touch") return;
        if (
            !current?.matches(":focus-within") ||
            !current.querySelector(
                "input:focus,select:focus,textarea:focus,:focus-visible",
            )
        )
            hide();
    });
    root.addEventListener("focusout", (e) => {
        if (
            current &&
            !root.contains(e.relatedTarget as Node | null) &&
            !root.matches(":hover")
        )
            hide();
    });
    return { extend, hide };
}
