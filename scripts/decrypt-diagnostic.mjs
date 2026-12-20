import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { compactDecrypt, importPKCS8 } from "jose";

async function privateKey() {
    const pemFile = process.env.ANNOTATION_DIAGNOSTICS_PRIVATE_KEY;
    if (pemFile) return readFile(pemFile, "utf8");
    if (process.platform !== "win32") throw new Error("Set ANNOTATION_DIAGNOSTICS_PRIVATE_KEY to an authorized PKCS#8 PEM file");
    const encoded = execFileSync("pwsh", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `
        $ErrorActionPreference = 'Stop'
        Add-Type -AssemblyName System.Security.Cryptography.ProtectedData
        $wrapped = [System.IO.File]::ReadAllBytes('D:/AppData/AnnotationCapture/DiagnosticsKeys/github-diagnostics-rsa.dpapi')
        $clear = [System.Security.Cryptography.ProtectedData]::Unprotect($wrapped, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
        try { [Console]::Write([Convert]::ToBase64String($clear)) }
        finally { [Array]::Clear($clear) }
    `], { encoding: "utf8", windowsHide: true });
    return `-----BEGIN PRIVATE KEY-----\n${encoded}\n-----END PRIVATE KEY-----`;
}

try {
    const [input, output] = process.argv.slice(2);
    if (!input || !output) throw new Error("Usage: node scripts/decrypt-diagnostic.mjs record.jwe output.json");
    const key = await importPKCS8(await privateKey(), "RSA-OAEP-256");
    const { plaintext, protectedHeader } = await compactDecrypt(await readFile(input), key, {
        keyManagementAlgorithms: ["RSA-OAEP-256"], contentEncryptionAlgorithms: ["A256GCM"],
    });
    if (protectedHeader.cty !== "application/gzip") throw new Error("Unexpected diagnostic content type");
    const json = JSON.parse(gunzipSync(plaintext, { maxOutputLength: 112 * 1024 * 1024 }));
    if (json.schema !== 1 || !json.id || !json.category) throw new Error("Unexpected diagnostic record schema");
    await writeFile(output, `${JSON.stringify(json, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    console.log(`Decrypted ${json.id} (${json.category})`);
} catch (error) {
    console.error(error instanceof Error ? error.message : "Diagnostic decryption failed");
    process.exitCode = 1;
}
