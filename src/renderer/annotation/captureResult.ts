// The capture window and browser hosts differ in typesetting and clipboard
// permissions. Keep the result actions and their feedback identical.
export function captureResultSlot(
    slot: HTMLElement,
    preview: Node,
    parts: string[],
    copy: (index?: number) => Promise<unknown>,
    fill: (() => void) | undefined,
    t: (label: string) => string,
) {
    function control(parent: HTMLElement, kind: string, child: Node | string) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `ac-button ${kind}`;
        button.append(child);
        parent.append(button);
        return button;
    }
    const copyLabel = t("复制");
    function copyAction(target: HTMLButtonElement, index?: number) {
        const label =
            parts.length > 1 && index === undefined ? t("复制全部") : copyLabel;
        target.title = label;
        target.addEventListener("click", async (event) => {
            if (!event.isTrusted || target.disabled) return;
            target.disabled = true;
            target.dataset.copy = "";
            target.title = label;
            try {
                await copy(index);
                target.title = t("已复制到剪贴板");
                target.dataset.copy = "success";
            } catch {
                target.title = t("复制失败");
                target.dataset.copy = "error";
            } finally {
                target.disabled = false;
            }
        });
    }
    copyAction(control(slot, "ac-capture-result", preview));
    if (fill) {
        const button = control(slot, "ac-primary ac-fill-result", t("填入"));
        button.title = t("填入答题框，不提交答案");
        button.addEventListener("click", (event) => {
            if (event.isTrusted) fill();
        });
    }
    if (parts.length > 1) {
        const actions = document.createElement("div");
        actions.className = "ac-result-part-actions";
        slot.append(actions);
        parts.forEach((_, index) => {
            copyAction(
                control(
                    actions,
                    "ac-copy-result-part",
                    `${copyLabel} ${index + 1}`,
                ),
                index,
            );
        });
    }
}
