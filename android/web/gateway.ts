import type { LoginSession, PublicConfig } from "../../lib/annotation";
import { AnnotationAuth, serviceUrl } from "../../src/main/annotationAuth";
import { native } from "./native";

export function gateway(config: () => PublicConfig) {
    let session: LoginSession | null = JSON.parse(
        window.AndroidCapture.loadSession(),
    );
    const store = {
        public: config,
        session: () => session,
        saveSession(value: LoginSession) {
            window.AndroidCapture.saveSession(JSON.stringify(value));
            session = value;
        },
        clearSession() {
            window.AndroidCapture.saveSession("null");
            session = null;
        },
    };
    const request: typeof fetch = async (url, options) => {
        const id = crypto.randomUUID();
        const path = String(url).slice(serviceUrl.length);
        const signal = options?.signal;
        signal?.throwIfAborted();
        const cancel = () => {
            void native("cancelRequest", id);
        };
        signal?.addEventListener("abort", cancel, { once: true });
        try {
            const authorization = new Headers(options?.headers).get(
                "Authorization",
            );
            const reply = await native(
                "request",
                id,
                path,
                options?.body ?? null,
                authorization,
            );
            signal?.throwIfAborted();
            return new Response(reply.text, { status: reply.status });
        } finally {
            signal?.removeEventListener("abort", cancel);
        }
    };
    return new AnnotationAuth(store, () => {}, serviceUrl, request);
}
