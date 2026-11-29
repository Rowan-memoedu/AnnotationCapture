// The shared cache holds at most eight previews. Exact keys also keep lookup synchronous.
export function whitespaceKey(...parts: string[]) {
    return JSON.stringify(parts);
}
