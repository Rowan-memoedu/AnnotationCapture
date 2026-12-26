import { button, ele, p, view } from "dkh-ui";
import type { ArchiveHistoryEntry } from "../../../lib/annotation";
import { invoke } from "../../../lib/annotationIpc";
import { t } from "../../../lib/translate/translate";

export function installArchiveHistory(canNavigate: () => boolean) {
    const previous = button("↑")
        .class("ac-button")
        .attr({
            id: "ac-history-previous",
            type: "button",
            title: t("上一条批注"),
            ariaLabel: t("上一条批注"),
        });
    const next = button("↓")
        .class("ac-button")
        .attr({
            id: "ac-history-next",
            type: "button",
            title: t("下一条批注"),
            ariaLabel: t("下一条批注"),
            disabled: true,
        });
    const label = p().attr({ role: "status", ariaLive: "polite" });
    const controls = view("x")
        .class("ac-toolbar-group")
        .attr({ id: "ac-history-navigation" })
        .add([previous, next, label]);
    const image = ele("img").attr({
        id: "ac-history-image",
        alt: t("历史批注"),
        hidden: true,
    });
    const dialog = ele("dialog")
        .attr({ id: "ac-history-preview", ariaLabel: t("历史批注") })
        .add([image, view().attr({ id: "ac-history-footer" })])
        .addInto();
    const footer = dialog.el.querySelector<HTMLElement>("#ac-history-footer")!;
    let toolbar: HTMLElement;
    let entries: ArchiveHistoryEntry[] = [];
    let index = -1;
    let loading = false;
    let generation = 0;

    function refresh() {
        previous.el.disabled =
            loading || (dialog.el.open && index >= entries.length - 1);
        next.el.disabled = loading || !dialog.el.open;
        const nextLabel = t(
            dialog.el.open && index === 0 ? "返回批注" : "下一条批注",
        );
        next.el.title = nextLabel;
        next.el.setAttribute("aria-label", nextLabel);
    }
    function close() {
        generation++;
        loading = false;
        index = -1;
        entries = [];
        image.el.removeAttribute("src");
        image.el.hidden = true;
        label.el.textContent = "";
        if (toolbar && controls.el.parentElement !== toolbar)
            toolbar.prepend(controls.el);
        if (dialog.el.open) dialog.el.close();
        refresh();
    }
    async function navigate(direction: -1 | 1) {
        if (loading || !canNavigate()) return;
        if (direction === -1 && index < 0) return;
        if (direction === -1 && index === 0) {
            close();
            return;
        }
        if (dialog.el.open && index + direction >= entries.length) return;
        const request = ++generation;
        loading = true;
        label.el.textContent = t("正在读取历史批注…");
        refresh();
        try {
            if (!dialog.el.open) {
                toolbar = controls.el.parentElement!;
                footer.append(controls.el);
                dialog.el.showModal();
                const history = await invoke("archiveHistory");
                if (request !== generation) return;
                entries = history;
                if (!entries.length) {
                    close();
                    label.el.textContent = t("暂无历史记录");
                    return;
                }
            }
            index += direction;
            const entry = entries[index];
            image.el.hidden = true;
            const png = await invoke("archivePreview", entry);
            if (request !== generation) return;
            image.el.src = png;
            await image.el.decode();
            if (request !== generation) return;
            image.el.hidden = false;
            label.el.textContent = `${index + 1} / ${entries.length} · ${new Date(entry.capturedAt).toLocaleString()}`;
        } catch {
            if (request !== generation) return;
            if (index < 0) close();
            label.el.textContent = t("加载失败");
        } finally {
            if (request === generation) {
                loading = false;
                refresh();
            }
        }
    }
    previous.on("click", () => void navigate(1));
    next.on("click", () => void navigate(-1));
    dialog.on("cancel", (event) => event.preventDefault());
    return { controls, close, navigate, isOpen: () => dialog.el.open };
}
