// The capture window and browser hosts differ in typesetting and clipboard
// permissions. Keep the result actions and their feedback identical.
export function captureResultSlot(
    slot: HTMLElement,
    preview: Node,
    parts: string[],
    copy: (index?: number) => Promise<unknown>,
    fill: (() => void) | undefined,
    t: (label: string) => string,
    rows?: { preview: Node; fill?: () => void }[],
) {
    function control(parent: HTMLElement, kind: string, child: Node | string) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `ac-button ${kind}`;
        button.append(child);
        parent.append(button);
        return button;
    }
    const labels: Array<() => void> = [];
    function copyAction(target: HTMLButtonElement, index?: number) {
        const label = () =>
            t(parts.length > 1 && index === undefined ? "复制全部" : "复制");
        target.title = label();
        labels.push(() => {
            target.title =
                target.dataset.copy === "success"
                    ? t("已复制到剪贴板")
                    : target.dataset.copy === "error"
                      ? t("复制失败")
                      : label();
            if (index !== undefined && !rows)
                target.textContent = `${t("复制")} ${index + 1}`;
        });
        target.addEventListener("click", async (event) => {
            if (!event.isTrusted || target.disabled) return;
            target.disabled = true;
            target.dataset.copy = "";
            target.title = label();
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
    function fillAction(parent: HTMLElement, run: () => void) {
        const button = control(parent, "ac-primary ac-fill-result", t("填入"));
        button.title = t("填入答题框，不提交答案");
        labels.push(() => {
            button.textContent = t("填入");
            button.title = t("填入答题框，不提交答案");
        });
        button.addEventListener("click", (event) => {
            if (event.isTrusted) run();
        });
    }
    if (fill) fillAction(slot, fill);
    if (parts.length > 1) {
        const actions = document.createElement("div");
        actions.className = "ac-result-part-actions";
        slot.append(actions);
        parts.forEach((_, index) => {
            const row = rows?.[index];
            if (row) {
                const line = document.createElement("div");
                line.className = "ac-result-row";
                line.dataset.index = String(index + 1);
                actions.append(line);
                copyAction(
                    control(line, "ac-copy-result-part", row.preview),
                    index,
                );
                if (row.fill) fillAction(line, row.fill);
                return;
            }
            copyAction(
                control(
                    actions,
                    "ac-copy-result-part",
                    `${t("复制")} ${index + 1}`,
                ),
                index,
            );
        });
    }
    return () => {
        for (const refresh of labels) refresh();
    };
}
