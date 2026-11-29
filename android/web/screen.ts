export default function initScreenshots() {
    return async () => {
        const response = await fetch("./frame.png", { cache: "no-store" });
        if (!response.ok) throw Error("未能读取本次截图");
        const bitmap = await createImageBitmap(await response.blob());
        const { width, height } = bitmap;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d", { willReadFrequently: true })!;
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        const pixels = context.getImageData(0, 0, width, height);
        canvas.width = canvas.height = 0;
        const viewport = document.documentElement;
        const scaleFactor = Math.max(
            width / viewport.clientWidth,
            height / viewport.clientHeight,
        );
        const bounds = { x: 0, y: 0, width, height };
        return {
            type: "normal",
            window: [],
            screen: [
                {
                    id: 0,
                    size: { width, height },
                    bounds,
                    scaleFactor,
                    capture: async () => ({ toImageData: () => pixels }),
                },
            ],
        };
    };
}
