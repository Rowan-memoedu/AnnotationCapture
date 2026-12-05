export type InkBox = {
    left: number;
    top: number;
    width: number;
    height: number;
};
type Item = { getBoundingRect(): InkBox };
type Row<T> = { objects: T[]; box: InkBox };

export function unionBox(a: InkBox, b: InkBox): InkBox {
    const left = Math.min(a.left, b.left);
    const top = Math.min(a.top, b.top);
    return {
        left,
        top,
        width: Math.max(a.left + a.width, b.left + b.width) - left,
        height: Math.max(a.top + a.height, b.top + b.height) - top,
    };
}

/** A new line starts below the previous one, usually with a return to its left margin.
 * Keep a stacked fraction and its denominator together while the pen advances across a line. */
export function derivationRows<T extends Item>(items: T[], latest: T) {
    const earlier: Row<T>[] = [];
    let current: Row<T> | undefined;
    for (const object of items) {
        const box = object.getBoundingRect();
        const row = current?.box;
        const em = Math.max(12, row?.height ?? 0, box.height);
        const startsWithAccent =
            row &&
            row.height < box.height * 0.3 &&
            row.width < box.height * 0.45 &&
            box.left <= row.left + box.height &&
            box.left + box.width >= row.left - box.height &&
            box.top - row.top < box.height * 1.1;
        const wraps =
            row &&
            box.top >= row.top + row.height * 0.64 &&
            box.top + box.height / 2 > row.top + row.height * 0.85 &&
            box.left < row.left + row.width * 0.45 &&
            row.left + row.width - box.left > em;
        const separate =
            row &&
            !startsWithAccent &&
            (box.top > row.top + row.height + Math.max(12, em * 0.48) ||
                box.top + box.height < row.top - em ||
                box.left > row.left + row.width + Math.max(48, em * 3));
        if (!current || wraps || separate) {
            if (current) earlier.push(current);
            current = { objects: [object], box };
        } else {
            current.objects.push(object);
            current.box = unionBox(current.box, box);
        }
    }
    if (!current?.objects.includes(latest)) return;
    const context: Row<T>[] = [];
    let lower = current.box;
    for (const row of earlier.slice(-3).reverse()) {
        const upper = row.box;
        const em = Math.max(12, upper.height, lower.height);
        if (
            lower.top <= upper.top + upper.height * 0.5 ||
            lower.top - upper.top - upper.height > 3 * em ||
            Math.abs(lower.left - upper.left) > 2.5 * em ||
            lower.left > upper.left + upper.width + em
        )
            break;
        context.unshift(row);
        lower = upper;
    }
    return { context, current };
}
