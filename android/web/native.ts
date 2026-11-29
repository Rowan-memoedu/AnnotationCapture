declare global {
    interface Window {
        AndroidCapture: {
            call(id: string, method: string, args: string): void;
            loadSession(): string;
            saveSession(json: string): void;
        };
        captureReply(id: string, ok: boolean, result: unknown): void;
    }
}
const pending = new Map<
    string,
    { resolve(v: any): void; reject(e: Error): void }
>();
window.captureReply = (id, ok, result) => {
    const task = pending.get(id);
    if (!task) return;
    pending.delete(id);
    if (ok) task.resolve(result);
    else task.reject(Error(String(result)));
};
export function native(method: string, ...args: unknown[]): Promise<any> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try {
            window.AndroidCapture.call(id, method, JSON.stringify(args));
        } catch (error) {
            pending.delete(id);
            reject(error);
        }
    });
}
