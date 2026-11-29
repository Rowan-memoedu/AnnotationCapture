import { whiteboardSettings } from "./whiteboard";

export function capturePreferences() {
    return {
        whiteboard: whiteboardSettings(),
        shortcut: "Control+Alt+S",
        fullShortcut: "Alt+W",
        ocrShortcut: "Control+Alt+O",
        penColor: "#ff0000",
        penWidth: 2,
        pressureEnabled: true,
        pressureSensitivity: 50,
        scribbleEnabled: true,
        showMagnifier: false,
        outputFormat: "latex" as const,
        formulaFont: "stix2" as const,
        lassoRule: "intersect" as const,
    };
}
