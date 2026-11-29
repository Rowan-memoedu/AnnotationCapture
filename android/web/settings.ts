import { captureDefaults } from "../../src/main/captureDefaults";

declare const __PRODUCT__: string;
const defaults = captureDefaults(__PRODUCT__, "");
const saved = JSON.parse(localStorage.getItem("capture-settings") || "{}");

export default {
    get(key: string) {
        if (Object.hasOwn(saved, key)) return saved[key];
        return key
            .split(".")
            .reduce((value, part) => value?.[part], defaults as any);
    },
    set(key: string, value: unknown) {
        saved[key] = value;
        localStorage.setItem("capture-settings", JSON.stringify(saved));
    },
};
