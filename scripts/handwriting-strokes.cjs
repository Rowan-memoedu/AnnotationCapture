const fs = require('node:fs');
const { parseArgs } = require('node:util');

// Original single-line pen paths. Coordinates are on a ten-unit baseline grid.
// A slash lifts the pen. These are deliberately strokes, not font outlines.
const glyphs = {
    '0': '5,0 2,1 1,5 2,9 5,10 8,9 9,5 8,1 5,0',
    '1': '2,3 5,0 5,10/2,10 8,10',
    '2': '1,2 3,0 7,0 9,2 8,4 1,10 9,10',
    '3': '1,1 5,0 8,1 9,3 7,5 4,5 7,5 9,7 8,9 5,10 1,9',
    '4': '7,0 1,7 9,7/7,0 7,10',
    '5': '9,0 2,0 1,5 5,4 8,5 9,7 8,9 4,10 1,9',
    '6': '8,1 5,0 2,3 1,7 2,9 5,10 8,9 9,7 8,5 5,4 2,5',
    '7': '1,0 9,0 4,10',
    '8': '5,0 2,1 1,3 3,5 7,6 9,8 8,10 4,10 1,9 1,7 4,5 8,3 8,1 5,0',
    '9': '8,6 5,7 2,6 1,3 2,1 5,0 8,1 9,4 8,8 5,10 2,10',
    'a': '7,5 4,4 2,5 1,8 3,10 5,10 7,8/7,4 7,10 9,10',
    'b': '2,0 2,10/2,6 5,4 8,5 9,7 8,9 5,10 2,9',
    'c': '8,5 5,4 2,5 1,7 2,9 5,10 8,9',
    'd': '7,5 4,4 2,5 1,8 3,10 5,10 7,8/7,0 7,10',
    'e': '1,7 8,7 7,5 4,4 2,5 1,8 3,10 7,10 9,9',
    'f': '8,1 6,0 4,1 3,3 3,12/1,5 7,5',
    'g': '7,5 4,4 1,5 1,8 3,10 5,10 7,8/7,4 7,12 5,14 2,14 1,13',
    'h': '2,0 2,10/2,6 4,4 7,4 8,6 8,10',
    'i': '3,4 3,10 5,10/3,1 3,1.3',
    'j': '5,4 5,12 3,14 1,13/5,1 5,1.3',
    'k': '2,0 2,10/8,4 2,7 8,10',
    'l': '3,0 3,9 5,10',
    'm': '1,10 1,4 2,6 4,4 6,5 6,10/6,6 8,4 10,5 11,7 11,10',
    'n': '1,10 1,4 2,6 5,4 8,5 8,10',
    'o': '5,4 2,5 1,7 2,9 5,10 8,9 9,7 8,5 5,4',
    'p': '2,4 2,14/2,6 5,4 8,5 9,7 8,9 5,10 2,9',
    'q': '7,6 5,4 2,5 1,7 2,9 5,10 7,8/7,4 7,14 9,12',
    'r': '2,10 2,4 3,6 5,4 8,5',
    's': '8,5 5,4 2,5 2,7 7,8 8,9 5,10 1,9',
    't': '4,1 4,8 5,10 8,9/1,4 8,4',
    'u': '1,4 1,8 2,10 5,10 7,8/7,4 7,10 9,10',
    'v': '1,4 5,10 9,4',
    'w': '1,4 3,10 6,5 8,10 11,4',
    'x': '1,4 8,10/8,4 1,10',
    'y': '1,4 4,10 8,4/6,8 3,13 1,14',
    'z': '1,4 8,4 1,10 8,10',
    'A': '0,10 5,0 10,10/2,6 8,6',
    'B': '1,10 1,0 6,0 9,2 8,4 5,5 1,5/5,5 9,6 10,8 8,10 1,10',
    'C': '9,1 6,0 3,1 1,3 0,5 1,8 3,10 6,10 9,9',
    'D': '1,10 1,0 5,0 8,2 10,5 8,8 5,10 1,10',
    'E': '9,0 1,0 1,10 9,10/1,5 7,5',
    'F': '1,10 1,0 9,0/1,5 7,5',
    'G': '9,1 6,0 3,1 1,4 1,7 3,9 6,10 9,9 9,6 5,6',
    'H': '1,0 1,10/9,0 9,10/1,5 9,5',
    'I': '1,0 7,0/4,0 4,10/1,10 7,10',
    'J': '2,0 9,0/7,0 7,8 5,10 2,10 0,8',
    'K': '1,0 1,10/9,0 1,5 9,10',
    'L': '1,0 1,10 9,10',
    'M': '1,10 1,0 6,7 11,0 11,10',
    'N': '1,10 1,0 9,10 9,0',
    'O': '5,0 2,1 0,5 2,9 5,10 8,9 10,5 8,1 5,0',
    'P': '1,10 1,0 6,0 9,2 8,4 6,5 1,5',
    'Q': '5,0 2,1 0,5 2,9 5,10 8,9 10,5 8,1 5,0/6,7 10,11',
    'R': '1,10 1,0 6,0 9,2 8,4 6,5 1,5/5,5 10,10',
    'S': '9,1 6,0 2,1 1,3 3,5 7,6 9,8 7,10 3,10 0,9',
    'T': '0,0 10,0/5,0 5,10',
    'U': '1,0 1,7 3,10 7,10 9,7 9,0',
    'V': '0,0 5,10 10,0',
    'W': '0,0 3,10 6,2 9,10 12,0',
    'X': '0,0 10,10/10,0 0,10',
    'Y': '0,0 5,5 10,0/5,5 5,10',
    'Z': '0,0 10,0 0,10 10,10',
    '+': '1,5 9,5/5,1 5,9',
    '-': '1,5 9,5',
    '=': '1,3.5 9,3.5/1,6.5 9,6.5',
    '±': '5,0 5,7/1,3.5 9,3.5/1,10 9,10',
    '×': '2,2 8,8/8,2 2,8',
    '÷': '1,5 9,5/5,1.5 5,1.8/5,8.2 5,8.5',
    '·': '3,5 3.2,5.2',
    '.': '2,9.7 2.2,10',
    ',': '3,9 3,11 1,12',
    ':': '2,4 2.2,4.2/2,9 2.2,9.2',
    ';': '2,4 2.2,4.2/3,9 3,11 1,12',
    '/': '0,10 7,0',
    '(': '5,-1 2,2 1,5 2,8 5,11',
    ')': '1,-1 4,2 5,5 4,8 1,11',
    '[': '5,-1 1,-1 1,11 5,11',
    ']': '1,-1 5,-1 5,11 1,11',
    '{': '6,-1 3,-1 2,1 2,3 0,5 2,7 2,9 3,11 6,11',
    '}': '0,-1 3,-1 4,1 4,3 6,5 4,7 4,9 3,11 0,11',
    '|': '2,-1 2,11',
    '<': '9,1 1,5 9,9',
    '>': '1,1 9,5 1,9',
    '≤': '9,0 1,4 9,8/1,10 9,10',
    '≥': '1,0 9,4 1,8/1,10 9,10',
    '≠': '1,3.5 9,3.5/1,6.5 9,6.5/7,0 3,10',
    '≈': '0,4 2,2 4,2 6,4 8,4 10,2/0,8 2,6 4,6 6,8 8,8 10,6',
    '∞': '5,5 2,2 0,3 0,7 2,8 5,5 8,2 10,3 10,7 8,8 5,5',
    '∫': '8,-2 6,-2 4,0 3,9 2,12 0,12',
    '∑': '9,0 1,0 6,5 1,10 9,10',
    '∪': '1,3 1,7 3,10 7,10 9,7 9,3',
    '∩': '1,10 1,6 3,3 7,3 9,6 9,10',
    '∈': '9,2 5,2 2,4 1,6 2,8 5,10 9,10/1,6 8,6',
    '∅': '5,2 2,3 1,6 2,9 5,10 8,9 9,6 8,3 5,2/2,11 8,1',
    '°': '3,0 1,1 1,3 3,4 5,3 5,1 3,0',
    '%': '1,10 9,0/2,0 0,1 0,3 2,4 4,3 4,1 2,0/8,6 6,7 6,9 8,10 10,9 10,7 8,6',
    '!': '3,0 3,7/3,10 3.2,10',
    '?': '1,2 3,0 6,0 8,2 7,4 4,6 4,7/4,10 4.2,10',
    "'": '3,0 2,3',
    'π': '0,4 10,4/3,4 2,8 1,10/7,4 7,8 8,10 10,10',
    'θ': '5,0 2,2 1,5 2,9 5,10 8,8 9,5 8,1 5,0/2,5 8,5',
    'α': '7,5 4,4 2,5 1,8 3,10 5,9 8,4/6,7 8,10 10,9',
    'β': '2,14 2,4 4,0 7,0 9,2 8,4 5,5 8,6 9,8 7,10 4,10 2,9',
    'γ': '0,4 3,4 5,7 5,14/9,4 5,9',
    'μ': '2,4 1,14/2,8 4,10 6,9 8,4/8,4 8,9 10,10',
    'λ': '1,0 4,1 6,5 9,10/5,5 1,10',
    'Δ': '0,10 5,0 10,10 0,10',
};

// Common real writing alternatives: forms intentionally share the same value.
const alternateGlyphs = {
    '0': '5,0 2,2 1,6 3,10 6,10 9,7 9,3 7,0 5,0',
    '1': '3,2 6,0 6,10',
    '2': '1,2 4,0 8,1 9,3 6,6 1,10 6,9.5 9,10',
    '4': '7,0 1,7 7,7 7,0 7,10',
    '5': '9,0 2,1 2,5 5,4 8,6 8,9 5,10 1,9',
    '7': '0,0 10,0 4,10/3,5 8,5',
    '8': '5,0 2,1 2,3 5,5 8,7 8,9 5,10 2,9 1,7 5,5 8,3 8,1 5,0',
    'x': '1,4 3,6 6,10 8,10/8,4 6,5 3,8 1,10',
    'y': '1,4 1,7 3,9 6,8 8,4 7,10 4,13 1,14',
    'z': '1,4 8,4 1,10 9,10/2,7 7,7',
    'a': '2,5 5,4 7,6 6,9 3,10 1,8 2,5/7,5 7,8 8,10 10,9',
};
const curvedGlyphs = new Set(Array.from('0235689abcdegjmnoprstuyBCDGJOPQRSU(){}∞∫∪∩∈∅°θαβγμ?'));

const commands = {
    times: '×', cdot: '·', div: '÷', pm: '±', le: '≤', leq: '≤',
    ge: '≥', geq: '≥', neq: '≠', ne: '≠', approx: '≈', infty: '∞',
    pi: 'π', theta: 'θ', alpha: 'α', beta: 'β', gamma: 'γ', mu: 'μ',
    lambda: 'λ', Delta: 'Δ', int: '∫', sum: '∑', cup: '∪', cap: '∩',
    in: '∈', emptyset: '∅', varnothing: '∅', circ: '°',
    '%': '%', '|': '|', '{': '{', '}': '}', ',': ' ', ';': ' ',
};
const textCommands = new Set(['sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'log', 'ln', 'lim', 'exp', 'arcsin', 'arccos', 'arctan']);
const unicodeScripts = {
    '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5',
    '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '₀': '0', '₁': '1',
    '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7',
    '₈': '8', '₉': '9', '⁻': '-', '₋': '-', '⁺': '+', '₊': '+',
};

function bounds(strokes) {
    const points = strokes.flat();
    if (!points.length) return { left: 0, top: 0, right: 0, bottom: 0 };
    return points.reduce(({ left, top, right, bottom }, [x, y]) => ({
        left: Math.min(left, x), top: Math.min(top, y),
        right: Math.max(right, x), bottom: Math.max(bottom, y),
    }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
}

function layout(width, strokes) {
    const { top, bottom } = bounds(strokes);
    return { width, ascent: Math.max(0, -top), descent: Math.max(0, bottom), strokes };
}

function shift(item, scale, x, y) {
    return item.strokes.map(stroke => stroke.map(([a, b]) => [a * scale + x, b * scale + y]));
}

function roundStroke(stroke, closed = false) {
    if (stroke.length < 3) return stroke;
    const count = closed ? stroke.length - 1 : stroke.length;
    const interpolate = ([x, y], [a, b], part) => [x + (a - x) * part, y + (b - y) * part];
    const result = [];
    for (let index = 0; index < count; index++) {
        const point = stroke[index];
        if (!closed && (index === 0 || index === count - 1)) {
            result.push(point);
            continue;
        }
        const previous = stroke[(index + count - 1) % count], next = stroke[(index + 1) % count];
        const incoming = [point[0] - previous[0], point[1] - previous[1]];
        const outgoing = [next[0] - point[0], next[1] - point[1]];
        const dot = incoming[0] * outgoing[0] + incoming[1] * outgoing[1];
        const magnitude = Math.hypot(...incoming) * Math.hypot(...outgoing);
        // Keep abrupt reversals and sharp angles; soften the arc samples between them.
        if (!magnitude || dot / magnitude < -.35) {
            result.push(point);
            continue;
        }
        const start = interpolate(point, previous, .30);
        const end = interpolate(point, next, .30);
        result.push(start, interpolate(interpolate(start, point, .5), interpolate(point, end, .5), .5), end);
    }
    if (closed) result.push(result[0]);
    return result;
}

function glyph(char, random, style) {
    if (char === ' ') return layout(.42, []);
    const useAlternate = style !== 'clear' && alternateGlyphs[char] && random() < (style === 'rough' ? .7 : .35);
    const definition = useAlternate ? alternateGlyphs[char] : glyphs[char];
    if (!definition) throw Error(`Unsupported handwriting symbol: ${JSON.stringify(char)}`);
    const strokes = definition.split('/').map(stroke => {
        const points = stroke.split(' ').map(point => {
            const [x, y] = point.split(',').map(Number);
            return [x / 10, y / 10 - 1];
        });
        const closed = points.length > 3 && points[0].every((value, index) => value === points.at(-1)[index]);
        return curvedGlyphs.has(char) ? roundStroke(points, closed) : points;
    });
    return layout(bounds(strokes).right + .12, strokes);
}

function sequence(items) {
    let width = 0;
    const strokes = [];
    for (const item of items) {
        strokes.push(...shift(item, 1, width, 0));
        width += item.width + .09;
    }
    return layout(width, strokes);
}

function fraction(numerator, denominator) {
    const scale = .76;
    const width = Math.max(numerator.width, denominator.width) * scale + .24;
    const top = shift(numerator, scale, (width - numerator.width * scale) / 2, -.50 - numerator.descent * scale);
    const bottom = shift(denominator, scale, (width - denominator.width * scale) / 2, -.20 + denominator.ascent * scale);
    return layout(width, [...top, [[.04, -.35], [width - .04, -.35]], ...bottom]);
}

function radical(inside) {
    const x = .78;
    const top = -Math.max(inside.ascent, .8) - .12;
    const width = x + inside.width + .09;
    return layout(width, [[[0, -.36], [.20, -.45], [.39, .05], [.65, top], [width, top]], ...shift(inside, 1, x, 0)]);
}

function scripted(item, upper, lower) {
    const scale = .57;
    const x = item.width + .03;
    const strokes = [...item.strokes];
    if (upper) strokes.push(...shift(upper, scale, x, -Math.max(item.ascent * .78, .65) - upper.descent * scale));
    if (lower) strokes.push(...shift(lower, scale, x, .30));
    return layout(x + Math.max(upper?.width ?? 0, lower?.width ?? 0) * scale, strokes);
}

function parseLine(source, random, style) {
    // Expand the common Unicode minus and superscript/subscript forms.
    const translate = value => Array.from(value, char => unicodeScripts[char]).join('');
    const text = source.normalize('NFC').replaceAll('−', '-')
        .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/gu, value => `^{${translate(value)}}`)
        .replace(/[₀₁₂₃₄₅₆₇₈₉₋₊]+/gu, value => `_{${translate(value)}}`);
    let cursor = 0;
    const handGlyph = char => glyph(char, random, style);
    function group() {
        while (text[cursor] === ' ') cursor++;
        if (text[cursor] !== '{') return atom();
        cursor++;
        const item = parseSequence(true);
        if (text[cursor++] !== '}') throw Error('Unclosed handwriting group');
        return item;
    }
    function atom() {
        const char = text[cursor++];
        if (char === undefined) throw Error('Missing handwriting expression');
        if (char === '{') {
            cursor--;
            return group();
        }
        if (char !== '\\') {
            if (char === '√') return radical(group());
            return handGlyph(char);
        }
        const command = text.slice(cursor).match(/^[a-zA-Z]+|^./)?.[0];
        if (!command) throw Error('Incomplete handwriting command');
        cursor += command.length;
        if (['frac', 'dfrac', 'tfrac'].includes(command)) return fraction(group(), group());
        if (command === 'sqrt') return radical(group());
        if (command === 'text' || command === 'mathrm') return group();
        if (command === 'left' || command === 'right') {
            if (text[cursor] === '.') { cursor++; return layout(0, []); }
            return atom();
        }
        if (textCommands.has(command)) {
            if (text[cursor] === ' ') cursor++;
            return sequence(Array.from(command, handGlyph));
        }
        if (!Object.hasOwn(commands, command)) throw Error(`Unsupported handwriting command: \\${command}`);
        if (text[cursor] === ' ' && /^[a-zA-Z]+$/.test(command)) cursor++;
        return handGlyph(commands[command]);
    }
    function parseSequence(inGroup = false) {
        const items = [];
        while (cursor < text.length && !(inGroup && text[cursor] === '}')) {
            if (text[cursor] === '^' || text[cursor] === '_') throw Error('Missing base for handwriting script');
            const item = atom();
            let upper, lower;
            while (text[cursor] === '^' || text[cursor] === '_') {
                const char = text[cursor];
                cursor++;
                if (char === '^') {
                    if (upper) throw Error('Duplicate handwriting superscript; use braces');
                    upper = group();
                } else {
                    if (lower) throw Error('Duplicate handwriting subscript; use braces');
                    lower = group();
                }
            }
            items.push(upper || lower ? scripted(item, upper, lower) : item);
        }
        return sequence(items);
    }
    return parseSequence();
}

function randomGenerator(seed) {
    let state = seed >>> 0 || 1;
    return () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return (state >>> 0) / 4294967296;
    };
}

const styles = {
    clear: { jitter: .008, slant: .025, skip: 0 },
    natural: { jitter: .035, slant: .13, skip: 0 },
    rough: { jitter: .072, slant: .26, skip: .08 },
};

function generateHandwriting(text, { box, seed = 1, style = 'natural' }) {
    if (typeof text !== 'string' || !text.trim()) throw Error('Handwriting text is required');
    if (!Object.hasOwn(styles, style)) throw Error(`Unknown handwriting style: ${style}`);
    if (!Number.isSafeInteger(seed)) throw Error('Seed must be an integer');
    if (!box || ![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width < 16 || box.height < 16)
        throw Error('Handwriting box must have finite coordinates and dimensions of at least 16px');
    const random = randomGenerator(seed);
    const rows = text.split(/\r?\n/).map(row => parseLine(row, random, style));
    const { jitter, slant, skip } = styles[style];
    const slantAngle = (random() * 2 - 1) * slant;
    const raw = [];
    let y = 0;
    for (const row of rows) {
        y += row.ascent;
        for (const stroke of row.strokes) {
            const offsetX = (random() * 2 - 1) * jitter * .45;
            const offsetY = (random() * 2 - 1) * jitter * .45;
            let driftX = 0, driftY = 0;
            raw.push(stroke.filter((_, index) => index === 0 || index === stroke.length - 1 || random() >= skip)
                .map(([a, b]) => {
                    // Neighboring samples drift together like a pen in motion; avoid sawtooth noise.
                    driftX = driftX * .72 + (random() * 2 - 1) * jitter * .45;
                    driftY = driftY * .72 + (random() * 2 - 1) * jitter * .45;
                    return [a - b * slantAngle + offsetX + driftX, y + b + offsetY + driftY];
                }));
        }
        y += row.descent + .48;
    }
    if (!raw.length) throw Error('No drawable handwriting');
    const limits = bounds(raw);
    // Preserve the original glyph proportions, fitting the full pen path inside the supplied box.
    const margin = 3;
    const factor = Math.min((box.width - margin * 2) / Math.max(limits.right - limits.left, .1),
        (box.height - margin * 2) / Math.max(limits.bottom - limits.top, .1));
    const originX = box.x + (box.width - (limits.right - limits.left) * factor) / 2;
    const originY = box.y + (box.height - (limits.bottom - limits.top) * factor) / 2;
    const strokes = raw.map(stroke => stroke.map(([a, b]) => [
        Math.round(originX + (a - limits.left) * factor), Math.round(originY + (b - limits.top) * factor),
    ]));
    return { strokes, bounds: bounds(strokes), seed, style };
}

async function drawHandwriting(mouse, handwriting, { steps = 3 } = {}) {
    for (const stroke of handwriting.strokes) {
        await mouse.move(...stroke[0]);
        await mouse.down();
        try {
            for (const point of stroke.slice(1)) await mouse.move(...point, { steps });
        } finally {
            await mouse.up();
        }
    }
}

function agentBrowserBatch(handwriting, { duration = 20, steps = 2 } = {}) {
    const batch = [];
    for (const stroke of handwriting.strokes) {
        batch.push(['mouse', 'move', ...stroke[0].map(String)], ['mouse', 'down', 'left']);
        for (const point of stroke.slice(1)) batch.push(['mouse', 'move', ...point.map(String), '--duration', String(duration), '--steps', String(steps)]);
        batch.push(['mouse', 'up', 'left']);
    }
    return batch;
}

module.exports = { generateHandwriting, drawHandwriting, agentBrowserBatch };

if (require.main === module) {
    const { values } = parseArgs({ options: {
        text: { type: 'string' }, file: { type: 'string' }, box: { type: 'string' },
        seed: { type: 'string', default: '1' }, style: { type: 'string', default: 'natural' },
        format: { type: 'string', default: 'json' }, help: { type: 'boolean' },
    } });
    if (values.help) {
        console.log('node scripts/handwriting-strokes.cjs --text "2x+3" --box x,y,width,height [--seed 1] [--style clear|natural|rough] [--format json|batch]');
        console.log('Use --file instead of --text for multiline handwriting. Batch output is only mouse commands; validate the target and canvas before executing.');
    } else {
        if (Boolean(values.text) === Boolean(values.file)) throw Error('Specify exactly one of --text or --file');
        if (!['json', 'batch'].includes(values.format)) throw Error('Format must be json or batch');
        const [x,y,width,height,...rest] = (values.box ?? '').split(',').map(Number);
        if (rest.length) throw Error('Box must be x,y,width,height');
        const handwriting = generateHandwriting(values.file ? fs.readFileSync(values.file, 'utf8') : values.text,
            { box: { x, y, width, height }, seed: Number(values.seed), style: values.style });
        console.log(JSON.stringify(values.format === 'batch' ? agentBrowserBatch(handwriting) : handwriting));
    }
}
