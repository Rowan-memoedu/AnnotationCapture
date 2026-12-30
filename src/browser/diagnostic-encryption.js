import { CompactEncrypt, importSPKI } from "jose";
import { diagnosticsPublicKey } from "../../lib/diagnosticsPublicKey";

let key;
export async function encryptRecognitionDiagnostic(record, publicKey = diagnosticsPublicKey) {
    const bytes = new Blob([JSON.stringify(record)]).stream().pipeThrough(new CompressionStream("gzip"));
    const compressed = new Uint8Array(await new Response(bytes).arrayBuffer());
    const recipient = publicKey === diagnosticsPublicKey
        ? await (key ??= importSPKI(publicKey, "RSA-OAEP-256")) : await importSPKI(publicKey, "RSA-OAEP-256");
    return new CompactEncrypt(compressed).setProtectedHeader({
        alg:"RSA-OAEP-256", enc:"A256GCM", cty:"application/gzip",
    }).encrypt(recipient);
}
