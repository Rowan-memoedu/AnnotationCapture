import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
    bindWindowsProfile,
    windowsDataRoot,
    windowsProfileFile,
} from "../../src/main/updateProfile";

it("reuses the original data directory when started without explicit arguments", async () => {
    const app = await mkdtemp(join(tmpdir(), "annotation-update-"));
    try {
        const original = join(app, "Original Data");
        const fallback = join(app, "AnnotationCapture-data");
        const profile = windowsProfileFile(app);
        mkdirSync(original);
        mkdirSync(fallback);
        writeFileSync(join(fallback, "annotation-settings.json"), "{}");
        bindWindowsProfile(profile, original);
        expect(windowsDataRoot(profile, app, undefined, fallback)).toBe(
            original,
        );
        expect(windowsDataRoot(profile, app, original, fallback)).toBe(
            original,
        );
        expect(() =>
            windowsDataRoot(profile, app, fallback, fallback),
        ).toThrow();
        expect(() => bindWindowsProfile(profile, fallback)).toThrow();
        expect(windowsDataRoot(profile, app, undefined, fallback)).toBe(
            original,
        );
        await rmdir(original);
        expect(() =>
            windowsDataRoot(profile, app, undefined, fallback),
        ).toThrow("原数据目录不可用");
    } finally {
        await rm(app, { recursive: true, force: true });
    }
});
