export async function encodeCanvasPng(
    canvas: HTMLCanvasElement,
    recoverArchive = false,
): Promise<string> {
    const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve),
    );
    if (!blob) {
        if (recoverArchive && canvas.width && canvas.height) {
            const context = canvas.getContext("2d");
            if (context && !context.isContextLost()) {
                const png = canvas.toDataURL("image/png");
                if (png.startsWith("data:image/png;base64,iVBORw0KGgo"))
                    return png;
            }
        }
        throw new Error("截图编码失败");
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}
