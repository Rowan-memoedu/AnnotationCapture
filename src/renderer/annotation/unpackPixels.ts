// ScreenFrame.exe encodes runs as RGB + extra copies. 255 means one opaque pixel.
export function unpackPixels(raw: Uint8Array, count: number) {
    const words = new Uint32Array(
        raw.buffer,
        raw.byteOffset,
        raw.byteLength / 4,
    );
    const pixels = new Uint32Array(count);
    let offset = 0;
    for (let i = 0; i < words.length; i++) {
        const word = words[i];
        const extra = word >>> 24;
        if (extra === 255) pixels[offset++] = word;
        else {
            const end = offset + extra + 1;
            const rgba = word | 0xff000000;
            if (extra < 16) {
                while (offset < end) pixels[offset++] = rgba;
            } else pixels.fill(rgba, offset, end);
            offset = end;
        }
    }
    if (offset !== count) throw new Error("Incomplete screen frame");
    return new Uint8ClampedArray(pixels.buffer);
}
