export function edgeTray(tray: HTMLElement, edge: "top" | "bottom", label: string): {
    near(value: boolean): void;
    hide(): void;
};
export function watchInkEdges(bottom: ReturnType<typeof edgeTray>, top: (value: boolean) => void): void;
