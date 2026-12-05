import { button, image } from "dkh-ui";
import { t } from "../../../lib/translate/translate";
import { getImgUrl } from "../root/root";

type Edge = "left" | "right" | "top" | "bottom";
const margin = 8;

export function installToolbarDock(
    options: HTMLElement,
    captureBar: HTMLElement,
    drawingBar: HTMLElement,
    drawingTools: HTMLElement,
    sizeBar: HTMLElement,
    setExpanded: (expanded: boolean) => void,
) {
    const parts = [drawingBar, captureBar];
    const controls = [...parts, sizeBar, options].map(({ id }) => id).join(" ");
    const dock = document.createElement("div");
    dock.id = "ac-docked-toolbar";
    document.body.append(dock);
    function icon(
        id: string,
        label: string,
        name: Parameters<typeof getImgUrl>[0],
        parent: HTMLElement,
    ) {
        return button("")
            .class("ac-tool-icon")
            .attr({ id, title: label, ariaLabel: label })
            .add(image(getImgUrl(name), "").class("icon"))
            .addInto(parent).el;
    }
    const collapse = icon(
        "ac-collapse-tools",
        t("收起工具栏"),
        "hide.svg",
        drawingTools,
    );
    collapse.setAttribute("aria-controls", controls);
    const hideSettings = icon(
        "ac-collapse-settings",
        t("收起设置栏"),
        "down.svg",
        options,
    );
    const showSettings = icon(
        "ac-expand-settings",
        t("展开设置栏"),
        "setting.svg",
        drawingTools,
    );
    for (const control of [hideSettings, showSettings])
        control.setAttribute("aria-controls", options.id);
    showSettings.setAttribute("aria-expanded", "false");
    hideSettings.setAttribute("aria-expanded", "true");
    showSettings.hidden = true;
    hideSettings.onclick = (event) => {
        options.hidden = true;
        showSettings.hidden = false;
        if (event.detail === 0) showSettings.focus({ preventScroll: true });
    };
    showSettings.onclick = (event) => {
        options.hidden = false;
        showSettings.hidden = true;
        if (event.detail === 0) hideSettings.focus({ preventScroll: true });
    };
    const label = t("展开工具栏");
    const ball = button("")
        .class("ac-button")
        .attr({
            id: "ac-toolbar-ball",
            hidden: true,
            ariaLabel: label,
            ariaExpanded: "false",
        })
        .add(image(getImgUrl("draw.svg"), "").class("icon"))
        .addInto().el;
    ball.setAttribute("aria-controls", controls);
    ball.title = label;

    let edge: Edge = "right";
    let x = window.innerWidth,
        y = window.innerHeight * 0.75;
    let drag:
        | {
              id: number;
              x: number;
              y: number;
              left: number;
              top: number;
              dx: number;
              dy: number;
          }
        | undefined;
    let dragged = false;
    let docked = false;
    let reposition = false;
    let frame: number | undefined;
    const size = 44;

    function place(left: number, top: number, snap = false) {
        const right = Math.max(margin, window.innerWidth - size - margin);
        const bottom = Math.max(margin, window.innerHeight - size - margin);
        x = Math.max(margin, Math.min(right, left));
        y = Math.max(margin, Math.min(bottom, top));
        if (snap) {
            const distances = {
                left: x - margin,
                right: right - x,
                top: y - margin,
                bottom: bottom - y,
            };
            for (const side of ["left", "right", "top", "bottom"] as const) {
                if (distances[side] < distances[edge]) edge = side;
            }
            if (edge === "left") x = margin;
            if (edge === "right") x = right;
            if (edge === "top") y = margin;
            if (edge === "bottom") y = bottom;
        }
        ball.style.translate = `${x}px ${y}px`;
    }

    function restorePosition() {
        place(
            edge === "right" ? window.innerWidth : edge === "left" ? 0 : x,
            edge === "bottom" ? window.innerHeight : edge === "top" ? 0 : y,
        );
    }

    function layout() {
        const width = dock.offsetWidth;
        const height = dock.offsetHeight;
        const right = Math.max(margin, window.innerWidth - width - margin);
        const bottom = Math.max(margin, window.innerHeight - height - margin);
        dock.style.left = `${edge === "right" ? right : Math.min(x, right)}px`;
        dock.style.top = `${edge === "bottom" ? bottom : Math.min(y, bottom)}px`;
        options.style.setProperty(
            "--ac-settings-bottom",
            `${edge === "bottom" ? height + 2 * margin : margin}px`,
        );
    }

    ball.onpointerdown = (event) => {
        if (event.button !== 0 || drag) return;
        drag = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            left: x,
            top: y,
            dx: 0,
            dy: 0,
        };
        dragged = false;
        ball.setPointerCapture(event.pointerId);
    };
    ball.onpointermove = (event) => {
        if (event.pointerId !== drag?.id) return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (!dragged) {
            if (Math.hypot(dx, dy) < 5) return;
            dragged = true;
            ball.dataset.dragging = "true";
        }
        drag.dx = dx;
        drag.dy = dy;
        if (frame !== undefined) return;
        frame = requestAnimationFrame(() => {
            frame = undefined;
            if (drag) place(drag.left + drag.dx, drag.top + drag.dy);
        });
    };
    function end(event: PointerEvent) {
        if (event.pointerId !== drag?.id) return;
        if (frame !== undefined) {
            cancelAnimationFrame(frame);
            frame = undefined;
        }
        if (dragged) {
            reposition = true;
            place(drag.left + drag.dx, drag.top + drag.dy, true);
        }
        drag = undefined;
        delete ball.dataset.dragging;
    }
    ball.onpointerup = ball.onpointercancel = ball.onlostpointercapture = end;
    ball.onclick = (event) => {
        if (dragged && event.detail) return;
        if (reposition && !docked) {
            dock.append(...parts);
            docked = true;
        }
        if (docked) dock.dataset.edge = edge;
        setExpanded(true);
        if (docked) layout();
        if (event.detail === 0) collapse.focus({ preventScroll: true });
    };
    collapse.onclick = (event) => {
        setExpanded(false);
        if (event.detail === 0) ball.focus({ preventScroll: true });
    };
    window.addEventListener("resize", () => {
        if (reposition) restorePosition();
        else place(x, y);
        if (docked && ball.hidden) layout();
    });
    new ResizeObserver(() => {
        if (docked && ball.hidden) layout();
    }).observe(dock);

    return (expanded: boolean) => {
        if (!expanded && ball.hidden && !reposition) {
            const anchor = collapse.getBoundingClientRect();
            place(
                anchor.left + (anchor.width - size) / 2,
                anchor.top + (anchor.height - size) / 2,
            );
        }
        for (const bar of [...parts, sizeBar, options]) {
            bar.classList.toggle("ac-toolbar-collapsed", !expanded);
            bar.inert = !expanded;
        }
        ball.hidden = expanded;
        if (!expanded && reposition) restorePosition();
    };
}
