export function edgeTray(tray: HTMLElement, edge: "top" | "bottom", label: string): {
    near(value: boolean, inCanvas?: boolean): void;
    hide(): void;
};
export function watchInkEdges(bottom: ReturnType<typeof edgeTray>, top: (value: boolean, inCanvas?: boolean) => void): void;
export function edgeTab(edge: "top" | "bottom", label: string): HTMLButtonElement;
