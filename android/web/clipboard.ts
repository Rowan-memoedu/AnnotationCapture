import { native } from "./native";
export async function writeText(text: string) {
    await native("clipboardText", text);
}
export async function writeImage(blob: Blob) {
    const png = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
    await native("clipboardImage", png);
}
