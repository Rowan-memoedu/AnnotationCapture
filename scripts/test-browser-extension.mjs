import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { academyQuestion } from "../browser/math-academy/question.mjs";
import { siteAdapter, siteMatches } from "../browser/sites.mjs";

const manifest = JSON.parse(
    readFileSync(new URL("../browser/manifest.json", import.meta.url)),
);

test("the site registry uses exactly the hosts granted by the shared manifest", () => {
    assert.deepEqual(siteMatches.toSorted(), manifest.host_permissions.toSorted());
    for (const url of [
        "https://mathacademy.com/tasks/fixture",
        "https://www.mathacademy.com/tasks/fixture",
    ]) {
        assert.equal(siteAdapter(url).id, "math-academy");
        assert.equal(siteAdapter(url).question, academyQuestion);
    }
    for (const url of [
        undefined,
        "http://www.mathacademy.com/tasks/fixture",
        "https://mathacademy.com.example.org/tasks/fixture",
        "https://example.org/?next=https://mathacademy.com",
    ]) {
        assert.equal(siteAdapter(url), undefined);
    }
});

test("Chrome and Edge retain the extension ID allowed by the native host", () => {
    const id = createHash("sha256")
        .update(Buffer.from(manifest.key, "base64"))
        .digest("hex")
        .slice(0, 32)
        .replace(/[0-9a-f]/g, (digit) => "abcdefghijklmnop"[parseInt(digit, 16)]);
    assert.equal(id, "gdejildelbenfhefjohighebigmnmame");
});
