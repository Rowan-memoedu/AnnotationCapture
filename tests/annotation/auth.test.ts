import { describe, expect, it, vi } from "vitest";
import type {
    LoginSession,
    OcrProvider,
    PublicConfig,
} from "../../lib/annotation";
import { whiteboardDefaults } from "../../lib/whiteboard";
import { AnnotationAuth } from "../../src/main/annotationAuth";

const session: LoginSession = {
    token: "A".repeat(43),
    accountId: "fixture-account",
    label: "测试用户",
};
function fixture(
    initial: LoginSession | null,
    request: typeof fetch,
    provider?: () => OcrProvider,
) {
    let current = initial;
    const config = {
        session: () => current,
        saveSession: vi.fn((value: LoginSession) => {
            current = value;
        }),
        clearSession: vi.fn(() => {
            current = null;
        }),
        public: () => ({ ocrProvider: provider?.() }) as PublicConfig,
    };
    const auth = new AnnotationAuth(
        config,
        () => {},
        "https://example.invalid/annotation/api",
        request,
    );
    return { auth, config };
}

describe("invitation sessions", () => {
    it("sends the selected rounding precision to the gateway, including zero", async () => {
        const problem = {
            question: "Approximate the result. [[s1]]",
            fields: [
                {
                    id: "s1",
                    format: "choice" as const,
                    current: "",
                    options: ["a", "b"],
                },
            ],
        };
        const request = vi.fn(async (_url, init) => {
            expect(JSON.parse(String(init?.body))).toMatchObject({
                includeCalculation: true,
                decimalPlaces: 0,
            });
            return Response.json({
                status: "ready",
                answers: [{ id: "s1", value: "a", computedValue: "1" }],
            });
        });
        const { auth } = fixture(session, request as typeof fetch);
        await expect(
            auth.recognizeFields(
                "ink",
                problem,
                new AbortController().signal,
                [],
                true,
                undefined,
                0,
            ),
        ).resolves.toEqual([{ id: "s1", value: "a", computedValue: "1" }]);
    });

    it("maps handwriting using the question's requested slots and rejects writes to occupied fields", async () => {
        const context = {
            question: "y = [[s1]], x = [[s2]]",
            fields: [
                { id: "s1", format: "latex" as const, current: "" },
                { id: "s2", format: "latex" as const, current: "0" },
            ],
        };
        let id = "s1";
        const request = vi.fn(async (_url, init) => {
            expect(JSON.parse(String(init?.body))).toEqual({
                png: "ink",
                context,
                includeReadings: true,
            });
            return Response.json({
                status: "ready",
                answers: [{ id, value: "\\displaystyle \\dfrac{1}{2}" }],
            });
        });
        const { auth } = fixture(session, request as typeof fetch);
        const signal = new AbortController().signal;
        await expect(
            auth.recognizeFields("ink", context, signal),
        ).resolves.toEqual([
            { id: "s1", value: "\\displaystyle \\dfrac{1}{2}" },
        ]);
        id = "s2";
        await expect(
            auth.recognizeFields("ink", context, signal),
        ).rejects.toThrow("不匹配");
    });
    it("retries a disconnected recognition request once with the same ink and abort signal", async () => {
        const context = {
            question: "Write the values. [[s1]]",
            fields: [{ id: "s1", format: "latex" as const, current: "" }],
        };
        const answer = { id: "s1", value: "3" };
        const disconnect = new TypeError("fetch failed");
        const request = vi
            .fn<typeof fetch>()
            .mockRejectedValueOnce(disconnect)
            .mockResolvedValueOnce(
                Response.json({ status: "ready", answers: [answer] }),
            )
            .mockRejectedValue(disconnect);
        const { auth } = fixture(session, request);
        const controller = new AbortController();
        await expect(
            auth.recognizeFields("ink", context, controller.signal),
        ).resolves.toEqual([answer]);
        expect(request).toHaveBeenCalledTimes(2);
        expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
        expect(request.mock.calls[1][1]?.signal).toBe(controller.signal);
        await expect(
            auth.recognizeFields("ink", context, controller.signal),
        ).rejects.toBe(disconnect);
        expect(request).toHaveBeenCalledTimes(4);
        controller.abort();
        await expect(
            auth.recognizeFields("ink", context, controller.signal),
        ).rejects.toBe(disconnect);
        expect(request).toHaveBeenCalledTimes(5);
    });
    it("uses the selected gateway provider and separates page caches", async () => {
        let selected: OcrProvider = "openai";
        const request = vi.fn(async (url: string, _options?: RequestInit) => {
            if (url.endsWith("/session"))
                return Response.json({
                    label: session.label,
                    providerReady: true,
                    ocrProviders: ["openai", "deepseek", "unknown"],
                });
            return Response.json({
                rects: [],
                latex: "x=1",
                model: "deepseek-flash",
                provider: JSON.parse(String(_options?.body)).provider,
            });
        });
        const { auth } = fixture(
            session,
            request as typeof fetch,
            () => selected,
        );
        expect((await auth.refresh()).ocrProviders).toEqual([
            "openai",
            "deepseek",
        ]);
        const signal = new AbortController().signal;
        await auth.detectWhitespace("fixture", whiteboardDefaults, signal);
        selected = "deepseek";
        await auth.detectWhitespace("fixture", whiteboardDefaults, signal);
        await auth.provider()!.recognize("fixture", signal, "text");
        await auth.provider()!.recognize("fixture", signal);
        expect(
            request.mock.calls
                .slice(1)
                .map(
                    ([, options]) => JSON.parse(String(options?.body)).provider,
                ),
        ).toEqual(["openai", "deepseek", "deepseek", undefined]);
        expect(
            JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body)),
        ).toEqual({
            png: "fixture",
            formulaMode: "shared",
        });
    });
    it("reuses page detections, separating changed preferences and sessions", async () => {
        const request = vi.fn(async () =>
            Response.json({
                rects: [{ x: 0.1, y: 0.1, width: 0.3, height: 0.3 }],
            }),
        );
        const { auth, config } = fixture(session, request as typeof fetch);
        const detect = (options = whiteboardDefaults) =>
            auth.detectWhitespace(
                "same-page",
                options,
                new AbortController().signal,
            );
        await detect();
        await detect();
        expect(request).toHaveBeenCalledTimes(1);
        await detect({ ...whiteboardDefaults, includeTaskbar: false });
        expect(request).toHaveBeenCalledTimes(2);
        config.saveSession({ ...session, token: "B".repeat(43) });
        await detect();
        expect(request).toHaveBeenCalledTimes(3);
    });
    it("allows a cancelled capture to leave one bounded request for the next capture", async () => {
        let respond!: (value: Response) => void;
        const request = vi.fn(
            () =>
                new Promise<Response>((resolve) => {
                    respond = resolve;
                }),
        );
        const { auth } = fixture(session, request as typeof fetch);
        const cancelled = new AbortController();
        const first = auth.detectWhitespace(
            "same-page",
            whiteboardDefaults,
            cancelled.signal,
        );
        const rejected = expect(first).rejects.toThrow();
        cancelled.abort();
        await rejected;
        expect(request.mock.calls[0][1]!.signal!.aborted).toBe(false);
        const second = auth.detectWhitespace(
            "same-page",
            whiteboardDefaults,
            new AbortController().signal,
        );
        respond(Response.json({ rects: [] }));
        await second;
        expect(request).toHaveBeenCalledTimes(1);
    });
    it("expires page coordinates and retries failures instead of caching them", async () => {
        const request = vi
            .fn()
            .mockRejectedValueOnce(new Error("offline"))
            .mockImplementation(async () => Response.json({ rects: [] }));
        const { auth } = fixture(session, request as typeof fetch);
        const detect = () =>
            auth.detectWhitespace(
                "page",
                whiteboardDefaults,
                new AbortController().signal,
            );
        await expect(detect()).rejects.toThrow("offline");
        await detect();
        const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
        try {
            await detect();
            expect(request).toHaveBeenCalledTimes(3);
        } finally {
            time.mockRestore();
        }
    });
    it("persists a login but never exposes its bearer token in UI state", async () => {
        const request = vi.fn(async () =>
            Response.json({ ...session, providerReady: false }),
        );
        const { auth, config } = fixture(null, request as typeof fetch);
        expect((await auth.login("AC-fixture-invite")).loggedIn).toBe(true);
        expect(config.saveSession).toHaveBeenCalledWith(session);
        expect(JSON.stringify(auth.public())).not.toContain(session.token);
        expect(auth.public().providerReady).toBe(false);
        expect(JSON.parse(request.mock.calls[0][1]!.body as string)).toEqual({
            inviteCode: "AC-fixture-invite",
        });
    });
    it("restores a saved session without requesting an invitation again", async () => {
        const request = vi.fn(async () =>
            Response.json({ label: session.label, providerReady: true }),
        );
        const { auth } = fixture(session, request as typeof fetch);
        const result = await auth.refresh();
        expect(result.verified).toBe(true);
        expect(result.providerReady).toBe(true);
        expect(request.mock.calls[0][0]).toContain("/session");
    });
    it("retains the saved login during network outages", async () => {
        const { auth, config } = fixture(
            session,
            vi.fn(async () => {
                throw new Error("offline");
            }) as typeof fetch,
        );
        expect((await auth.refresh()).loggedIn).toBe(true);
        expect(auth.public().verified).toBe(false);
        expect(config.session()).toEqual(session);
        expect(config.clearSession).not.toHaveBeenCalled();
    });
    it("invalidates a revoked session and refuses subsequent recognition", async () => {
        const { auth, config } = fixture(
            session,
            vi.fn(
                async () => new Response("", { status: 401 }),
            ) as typeof fetch,
        );
        await auth.refresh();
        expect(config.session()).toBeNull();
        expect(auth.provider()).toBeNull();
        expect(auth.public().loggedIn).toBe(false);
    });
    it("sends only the selected PNG and the user session to the gateway", async () => {
        const request = vi.fn(async () =>
            Response.json({
                latex: "\\frac{X+x}{2}",
                model: "configured-model",
            }),
        );
        const { auth } = fixture(session, request as typeof fetch);
        const result = await auth
            .provider()!
            .recognize(
                "data:image/png;base64,fixture",
                new AbortController().signal,
            );
        expect(result.latex).toBe("\\frac{X+x}{2}");
        const [url, input] = request.mock.calls[0];
        expect(url).toBe("https://example.invalid/annotation/api/recognize");
        expect(JSON.parse(input!.body as string)).toEqual({
            png: "data:image/png;base64,fixture",
            formulaMode: "shared",
        });
        expect(input!.headers).toEqual({
            Authorization: `Bearer ${session.token}`,
            "Content-Type": "application/json",
        });
    });
    it("rejects a late recognition response after logout", async () => {
        let complete!: (response: Response) => void;
        const request = vi.fn(
            () =>
                new Promise<Response>((resolve) => {
                    complete = resolve;
                }),
        );
        const { auth } = fixture(session, request as typeof fetch);
        const pending = auth
            .provider()!
            .recognize(
                "data:image/png;base64,fixture",
                new AbortController().signal,
            );
        auth.logout();
        complete(Response.json({ latex: "x", model: "fixture" }));
        await expect(pending).rejects.toThrow("登录状态已变化");
        expect(auth.provider()).toBeNull();
    });
    it("cannot restore a session when logout occurs during JSON decoding", async () => {
        let decode!: (value: unknown) => void;
        const response = {
            ok: true,
            status: 200,
            json: () =>
                new Promise((resolve) => {
                    decode = resolve;
                }),
        } as Response;
        for (const operation of ["refresh", "recognize", "login"] as const) {
            const { auth } = fixture(
                session,
                vi.fn(async () => response) as typeof fetch,
            );
            const pending =
                operation === "refresh"
                    ? auth.refresh()
                    : operation === "login"
                      ? auth.login("fixture")
                      : auth
                            .provider()!
                            .recognize("png", new AbortController().signal);
            await vi.waitFor(() => expect(decode).toBeTypeOf("function"));
            auth.logout();
            decode({
                ...session,
                latex: "x",
                model: "fixture",
                providerReady: true,
            });
            if (operation === "refresh") await pending;
            else await expect(pending).rejects.toThrow("登录状态已变化");
            expect(auth.public().loggedIn).toBe(false);
            expect(auth.provider()).toBeNull();
            decode = undefined as never;
        }
    });
    it("rejects invalid invitations, malformed server credentials and insecure remote URLs", async () => {
        const { auth, config } = fixture(
            null,
            vi.fn(
                async () => new Response("", { status: 401 }),
            ) as typeof fetch,
        );
        await expect(auth.login("invalid-code")).rejects.toThrow("邀请码无效");
        expect(config.saveSession).not.toHaveBeenCalled();
        const malformed = fixture(
            null,
            vi.fn(async () =>
                Response.json({ ...session, token: "short" }),
            ) as typeof fetch,
        );
        await expect(malformed.auth.login("valid-format-code")).rejects.toThrow(
            "无效数据",
        );
        expect(
            () =>
                new AnnotationAuth(
                    config,
                    () => {},
                    "http://external.example/api",
                ),
        ).toThrow("HTTPS");
    });
});
