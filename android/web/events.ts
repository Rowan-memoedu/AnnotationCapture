import { native } from "./native";
type Listener = (args: any[]) => void;
const handlers = new Map<string, Listener>();
export function renderOn(name: string, fn: Listener) {
    handlers.set(name, fn);
    if (name === "clip_init")
        requestAnimationFrame(() => {
            const display = {
                id: 0,
                size: { width: innerWidth, height: innerHeight },
                scaleFactor: devicePixelRatio,
            };
            fn([
                [display],
                undefined,
                0,
                undefined,
                new URL(location.href).searchParams.get("mode") || "full",
            ]);
        });
}
window.addEventListener("ac-android-finish", () =>
    handlers.get("annotation_finish")?.([]),
);
window.addEventListener(
    "click",
    (event) => {
        if ((event.target as Element).closest("#tool_save")) {
            event.preventDefault();
            event.stopImmediatePropagation();
            handlers.get("annotation_finish")?.([]);
        }
    },
    true,
);
window.addEventListener(
    "keydown",
    (event) => {
        if (event.ctrlKey && event.key.toLowerCase() === "s") {
            event.preventDefault();
            event.stopImmediatePropagation();
            handlers.get("annotation_finish")?.([]);
        }
    },
    true,
);
export function renderSend(name: string, args: any[]) {
    if (name === "clip_close") void native("close");
    if (name === "annotation_capture_failed")
        void native("error", String(args[0]));
}
export function renderSendSync(name: string) {
    throw Error("安卓不支持此桌面操作 " + name);
}
