/**
 * Whether two highlights mark one passage.
 *
 * A passage is where a highlight lands, not the words that asked for it. A
 * model that quotes half a sentence gets the whole sentence highlighted, and
 * the highlight keeps the quote as its text; the same sentence can also appear
 * twice on one page. So two highlights are compared by the rectangles they
 * cover, line by line. Their text settles the near cases, and stands in for the
 * rectangles when one side has none.
 *
 * Pure: plain records in, answers out. Rectangles may be in any frame, as long
 * as both sides of one comparison use the same one.
 */

/** `[x1, y1, x2, y2]`, the corners in either order. */
export type Rect = readonly number[];

/** A highlight already in the document, in the shape the check reads. */
export interface PassageAnnotation {
    /** Model-facing id, e.g. `u-ABCD1234`. */
    id: string;
    type: string;
    pageIndex: number | null;
    text: string;
    /** Where it sits, in Zotero's annotation frame. */
    rects?: Rect[] | null;
    authorName?: string | null;
    color?: string | null;
    comment?: string | null;
}

/** Where a new highlight would land. */
export interface Passage {
    pageIndex: number;
    text: string;
    /** In the frame of whatever it is compared with; absent when it could not be worked out. */
    rects?: Rect[] | null;
}

/**
 * Letters and digits only, case- and ligature-folded.
 *
 * Two copies of one sentence differ in what extraction did to them, not in
 * their words: `ﬁ` against `fi`, a line-break hyphen, a doubled space, a quote
 * mark Zotero kept and the extractor did not.
 */
export function passageSkeleton(text: string): string {
    return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Whether two texts are one passage: the same skeleton, or one holding the
 * other with at most a tenth of it missing — a highlight that stops a word
 * short of the sentence is still that sentence.
 */
export function samePassage(a: string, b: string): boolean {
    const x = passageSkeleton(a);
    const y = passageSkeleton(b);
    if (!x || !y) return false;
    if (x === y) return true;
    const [shorter, longer] = x.length <= y.length ? [x, y] : [y, x];
    return shorter.length >= 0.9 * longer.length && longer.includes(shorter);
}

type Box = [number, number, number, number];

function box(rect: Rect): Box | null {
    if (!Array.isArray(rect) || rect.length < 4) return null;
    const [a, b, c, d] = rect.slice(0, 4).map(Number);
    if (![a, b, c, d].every(Number.isFinite)) return null;
    const x1 = Math.min(a, c);
    const x2 = Math.max(a, c);
    const y1 = Math.min(b, d);
    const y2 = Math.max(b, d);
    return x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : null;
}

function unionLength(spans: Array<[number, number]>): number {
    spans.sort((x, y) => x[0] - y[0]);
    let length = 0;
    let reach = -Infinity;
    for (const [start, end] of spans) {
        if (end <= reach) continue;
        length += end - Math.max(start, reach);
        reach = end;
    }
    return length;
}

/**
 * How much of `a`'s length along its lines lies under `b`, 0 to 1.
 *
 * Measured along the line, so two highlights of one sentence agree however tall
 * each drew its lines: Zotero's own selection and the extraction's sentence
 * boxes differ in height, not in where a line starts and ends. A rectangle of
 * `b` counts toward a line of `a` when the two share at least half the height of
 * the taller one. A neighbouring line does not, and neither does one box
 * spanning several lines — what an extraction gives a paragraph it could not
 * split into sentences — for each single line inside it.
 */
function coverage(a: Box[], b: Box[], horizontal: boolean): number {
    const along = (r: Box): [number, number] => (horizontal ? [r[0], r[2]] : [r[1], r[3]]);
    const across = (r: Box): [number, number] => (horizontal ? [r[1], r[3]] : [r[0], r[2]]);
    let total = 0;
    let covered = 0;
    for (const line of a) {
        const [start, end] = along(line);
        const [low, high] = across(line);
        total += end - start;
        const spans: Array<[number, number]> = [];
        for (const other of b) {
            const [otherLow, otherHigh] = across(other);
            const shared = Math.min(high, otherHigh) - Math.max(low, otherLow);
            if (shared < 0.5 * Math.max(high - low, otherHigh - otherLow)) continue;
            const [otherStart, otherEnd] = along(other);
            const from = Math.max(start, otherStart);
            const to = Math.min(end, otherEnd);
            if (to > from) spans.push([from, to]);
        }
        covered += unionLength(spans);
    }
    return total > 0 ? Math.min(1, covered / total) : 0;
}

/**
 * How far two sets of rectangles are one highlight: the smaller of the share of
 * each that the other covers, 0 to 1. Null when either side has no usable
 * rectangle.
 *
 * Lines run along the longer side of the rectangles taken together, so a page
 * stored rotated — its lines upright in Zotero's frame — compares the same way.
 */
export function sharedExtent(a: readonly Rect[], b: readonly Rect[]): number | null {
    const boxesA = a.map(box).filter((r): r is Box => r !== null);
    const boxesB = b.map(box).filter((r): r is Box => r !== null);
    if (boxesA.length === 0 || boxesB.length === 0) return null;
    let width = 0;
    let height = 0;
    for (const [x1, y1, x2, y2] of [...boxesA, ...boxesB]) {
        width += x2 - x1;
        height += y2 - y1;
    }
    const horizontal = width >= height;
    return Math.min(coverage(boxesA, boxesB, horizontal), coverage(boxesB, boxesA, horizontal));
}

/** Overlap from which two highlights are one passage, whatever their text says. */
const SAME_PLACE = 0.85;
/** Overlap from which the same text makes them one passage. */
const SAME_TEXT_HERE = 0.5;

/**
 * Whether two highlights mark one passage.
 *
 * By position where both have one: nearly the same stretch of lines is one
 * passage; half of it is one if the text agrees too, which allows for one side
 * drawing its lines a little longer or shorter. Without a position on both
 * sides, by text alone.
 */
export function samePassageAt(
    a: { text: string; rects?: readonly Rect[] | null },
    b: { text: string; rects?: readonly Rect[] | null },
): boolean {
    const shared = a.rects?.length && b.rects?.length ? sharedExtent(a.rects, b.rects) : null;
    if (shared === null) return samePassage(a.text, b.text);
    return shared >= SAME_PLACE || (shared >= SAME_TEXT_HERE && samePassage(a.text, b.text));
}

/**
 * The highlight already on this passage, if any.
 *
 * Only highlights count: an underline, a sticky note or an image region is a
 * different mark, and a highlight beside one is not a copy of it. Authors the
 * caller passes in `ignoredAuthors` do not count either — the magenta anchor of
 * a conversation started from a selection sits on exactly the passage that
 * conversation is about.
 */
export function annotationOnPassage(
    annotations: readonly PassageAnnotation[],
    passage: Passage,
    ignoredAuthors: ReadonlySet<string> = new Set(),
): PassageAnnotation | null {
    return annotations.find((annotation) =>
        annotation.type === 'highlight'
        && annotation.pageIndex === passage.pageIndex
        && !ignoredAuthors.has(annotation.authorName ?? '')
        && samePassageAt(annotation, passage),
    ) ?? null;
}
