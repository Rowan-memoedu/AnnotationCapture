import { type OutputFormat, outputFormatLabels } from "../../../lib/annotation";

export function formatLabel(format: OutputFormat, forSubmit: boolean) {
    return forSubmit && format === "latex"
        ? "普通数学公式"
        : forSubmit && format === "calculatorCas"
          ? "CAS 化简"
          : outputFormatLabels[format];
}

// A temporary format change never changes the next recognition by itself.
export function bindDefaultFormat(
    outputFormat: HTMLSelectElement,
    saveDefault: HTMLButtonElement,
    status: HTMLElement,
    savedFormat: OutputFormat,
    save: (format: OutputFormat) => Promise<OutputFormat>,
    t: (label: string) => string,
) {
    saveDefault.disabled = outputFormat.value === savedFormat;
    saveDefault.addEventListener("click", async () => {
        if (saveDefault.disabled) return;
        const format = outputFormat.value as OutputFormat;
        saveDefault.disabled = true;
        saveDefault.setAttribute("aria-busy", "true");
        status.textContent = "";
        status.classList.remove("ac-error");
        try {
            savedFormat = await save(format);
            status.textContent = t("默认设置已保存");
        } catch (error) {
            status.textContent = String(error);
            status.classList.add("ac-error");
        } finally {
            saveDefault.removeAttribute("aria-busy");
            saveDefault.disabled = outputFormat.value === savedFormat;
        }
    });
    outputFormat.addEventListener("change", () => {
        saveDefault.disabled =
            saveDefault.hasAttribute("aria-busy") ||
            outputFormat.value === savedFormat;
        status.textContent = "";
        status.classList.remove("ac-error");
    });
}
