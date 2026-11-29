import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseChannel, repository } from "../../docs/release-channel.mjs";

function sample() {
    const assets = [
        "AnnotationCapture-1.2.3-windows-x64.zip",
        "AnnotationCapture-1.2.3-source.zip",
        "build-info.json",
        "SHA256SUMS.txt",
    ].map((name) => ({
        name,
        size: 1234,
        digest: "sha256:" + "a".repeat(64),
        browser_download_url:
            "https://github.com/" +
            repository +
            "/releases/download/v1.2.3/" +
            name,
    }));
    return {
        schema: 1,
        version: "1.2.4",
        source: "b".repeat(40),
        desktop: { tag_name: "v1.2.3", draft: false, assets },
    };
}
describe("published download channel", () => {
    it("keeps the previous desktop version for a service release", () => {
        const result = parseChannel(sample());
        expect(result.version).toBe("1.2.4");
        expect(result.desktop.tag_name).toBe("v1.2.3");
    });
    it("rejects draft, missing, unchecked and cross-repository assets", () => {
        const draft = sample();
        draft.desktop.draft = true;
        const missing = sample();
        missing.desktop.assets.pop();
        const unchecked = sample();
        unchecked.desktop.assets[0].digest = "";
        const foreign = sample();
        foreign.desktop.assets[0].browser_download_url =
            "https://example.org/package.zip";
        for (const value of [draft, missing, unchecked, foreign])
            expect(() => parseChannel(value)).toThrow();
    });
    it("ships only the public release listing as the static download fallback", () => {
        const page = readFileSync("docs/index.html", "utf8");
        expect(page).not.toMatch(/href="[^"]+\/releases\/(?:tag|download)\//);
        expect(page).toContain('data-file="mac" hidden');
    });
});
