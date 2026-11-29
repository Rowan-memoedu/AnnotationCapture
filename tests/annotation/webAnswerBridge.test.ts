import type { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { WebAnswerBridge } from "../../src/main/webAnswerBridge";
import { formatWebAnswers } from "../../src/main/webAnswerFormats";

it("keeps formula conversion specific to Math Academy, including old extensions", async () => {
    const bridge = new WebAnswerBridge();
    const peer = {} as Socket;
    const transport = bridge as unknown as {
        peers: Set<Socket>;
        send: (peer: Socket, message: object) => Promise<unknown>;
    };
    transport.peers.add(peer);
    const context = {
        question: "Fill [[s1]]",
        fields: [{ id: "s1", format: "latex", current: "" }],
    };
    const original = "\\displaystyle \\dfrac{1}{2}";
    const send = vi.spyOn(transport, "send");
    for (const [siteId, expected] of [
        [undefined, "\\frac{1}{2}"],
        ["math-academy", "\\frac{1}{2}"],
        ["fixture-site", original],
    ]) {
        send.mockResolvedValueOnce({ token: "fixture", siteId, context });
        const target = await bridge.bind({ x: 40, y: 40 });
        expect(target.siteId).toBe(siteId ?? "math-academy");
        send.mockResolvedValueOnce({ filled: 1 });
        await bridge.fill(
            target,
            formatWebAnswers(target, [{ id: "s1", value: original }]),
        );
        expect(send).toHaveBeenLastCalledWith(
            peer,
            expect.objectContaining({
                answers: [{ id: "s1", value: expected }],
            }),
            6500,
        );
    }
});
