/**
 * Whether two highlights mark one passage.
 *
 * Where a highlight lands decides it, not the words that asked for it: a quote
 * of half a sentence highlights the whole sentence and keeps the quote as its
 * text, and the same sentence can appear twice on a page. The text still
 * settles near cases, and stands in where a side has no position.
 */
import { describe, expect, it } from 'vitest';

import {
    annotationOnPassage,
    passageSkeleton,
    samePassage,
    samePassageAt,
    sharedExtent,
    type PassageAnnotation,
} from '../../../../src/services/annotations/passageMatch';

const SENTENCE = 'Foraging distance is limited by the colony\'s ﬁnite nectar supply in late summer.';

/** The sentence on two lines, as the extraction boxes it (top-left frame). */
const SENTENCE_LINES = [[72, 100, 540, 112], [72, 114, 300, 126]];

const annotation = (over: Partial<PassageAnnotation> = {}): PassageAnnotation => ({
    id: 'u-EXIST001',
    type: 'highlight',
    pageIndex: 1,
    text: SENTENCE,
    authorName: 'AlphainZ',
    color: '#ffd400',
    comment: 'Key limit on foraging.',
    ...over,
});

describe('samePassage', () => {
    it('folds case, ligatures and punctuation', () => {
        expect(passageSkeleton('“The ﬁnite supply.”')).toBe('thefinitesupply');
        expect(samePassage(SENTENCE, '"foraging distance is limited by the colonys finite nectar supply in late summer"')).toBe(true);
    });

    it('takes a highlight that stops a word short as the same sentence', () => {
        expect(samePassage(SENTENCE, 'Foraging distance is limited by the colony\'s finite nectar supply in late')).toBe(true);
    });

    it('does not take a fragment, or a different sentence, for the passage', () => {
        expect(samePassage(SENTENCE, 'Foraging distance')).toBe(false);
        expect(samePassage(SENTENCE, 'Flight time is limited by wing wear.')).toBe(false);
        expect(samePassage('', SENTENCE)).toBe(false);
    });
});

describe('sharedExtent', () => {
    it('is 1 for the same rectangles, in either corner order', () => {
        expect(sharedExtent(SENTENCE_LINES, SENTENCE_LINES)).toBe(1);
        expect(sharedExtent(SENTENCE_LINES, SENTENCE_LINES.map(([a, b, c, d]) => [c, d, a, b]))).toBe(1);
    });

    it('measures along the line, so lines drawn taller or shorter still agree', () => {
        // Zotero's own selection of the same sentence: a little taller, a hair shorter.
        const selection = [[72, 98, 538, 113], [72, 113, 301, 128]];
        expect(sharedExtent(SENTENCE_LINES, selection)).toBeGreaterThan(0.99);
    });

    it('is the smaller share: half a sentence against all of it is a half', () => {
        const firstHalf = [[72, 100, 306, 112]];
        expect(sharedExtent(firstHalf, [[72, 100, 540, 112]])).toBeCloseTo(0.5, 2);
    });

    it('does not count a line above or below, however much of the page they span', () => {
        expect(sharedExtent([[72, 100, 540, 112]], [[72, 140, 540, 152]])).toBe(0);
        // A line that merely touches is not the same line.
        expect(sharedExtent([[72, 100, 540, 112]], [[72, 109, 540, 121]])).toBe(0);
    });

    it('does not take a box spanning several lines for each line inside it', () => {
        // What an extraction gives a paragraph it could not split into sentences.
        const paragraph = [[72, 100, 540, 140]];
        expect(sharedExtent(paragraph, [[72, 114, 540, 126]])).toBe(0);
        expect(sharedExtent(paragraph, SENTENCE_LINES)).toBe(0);
        expect(sharedExtent(paragraph, [[72, 99, 540, 141]])).toBe(1);
    });

    it('counts overlapping rectangles on one line once', () => {
        const doubled = [[72, 100, 400, 112], [300, 100, 540, 112]];
        expect(sharedExtent(doubled, [[72, 100, 540, 112]])).toBe(1);
    });

    it('reads a page stored on its side the same way: lines upright in the frame', () => {
        // The two lines above, rotated a quarter turn.
        const upright = SENTENCE_LINES.map(([l, t, r, b]) => [t, l, b, r]);
        expect(sharedExtent(upright, upright)).toBe(1);
        // Half the first line against both lines: 234 of their 696.
        expect(sharedExtent(upright, [[100, 72, 112, 306]])).toBeCloseTo(234 / 696, 3);
    });

    it('is null when a side has no usable rectangle', () => {
        expect(sharedExtent([], SENTENCE_LINES)).toBeNull();
        expect(sharedExtent([[1, 2, 1, 9], [Number.NaN, 0, 4, 4]], SENTENCE_LINES)).toBeNull();
    });
});

describe('samePassageAt', () => {
    const existing = { text: SENTENCE, rects: SENTENCE_LINES };

    it('takes a half-sentence quote that highlights the whole sentence for that sentence', () => {
        expect(samePassageAt(existing, { text: 'the colony\'s finite nectar supply', rects: SENTENCE_LINES })).toBe(true);
    });

    it('does not take the same words elsewhere on the page for the passage', () => {
        expect(samePassageAt(existing, { text: SENTENCE, rects: [[72, 400, 540, 412], [72, 414, 300, 426]] })).toBe(false);
    });

    it('takes a highlight drawn somewhat shorter for the same sentence when the text agrees', () => {
        const shorter = [[72, 100, 540, 112], [72, 114, 120, 126]];
        expect(sharedExtent(SENTENCE_LINES, shorter)).toBeLessThan(0.85);
        expect(samePassageAt(existing, { text: SENTENCE, rects: shorter })).toBe(true);
        expect(samePassageAt(existing, { text: 'A different sentence altogether.', rects: shorter })).toBe(false);
    });

    it('does not take a passage twice as long for the sentence it starts with', () => {
        const withNext = [...SENTENCE_LINES, [300, 114, 540, 126], [72, 128, 300, 140]];
        expect(samePassageAt(existing, { text: `${SENTENCE} Recruits then fly the distance.`, rects: withNext })).toBe(false);
    });

    it('falls back to the text when a side has no position', () => {
        expect(samePassageAt(existing, { text: SENTENCE })).toBe(true);
        expect(samePassageAt({ text: SENTENCE, rects: [] }, { text: SENTENCE, rects: SENTENCE_LINES })).toBe(true);
        expect(samePassageAt(existing, { text: 'the colony\'s finite nectar supply' })).toBe(false);
    });
});

describe('annotationOnPassage', () => {
    const passage = { pageIndex: 1, text: SENTENCE };

    it('finds the highlight already on the passage', () => {
        expect(annotationOnPassage([annotation()], passage)?.id).toBe('u-EXIST001');
    });

    it('counts only highlights, on the same page', () => {
        expect(annotationOnPassage([annotation({ type: 'underline' })], passage)).toBeNull();
        expect(annotationOnPassage([annotation({ pageIndex: 2 })], passage)).toBeNull();
        expect(annotationOnPassage([annotation({ pageIndex: null })], passage)).toBeNull();
    });

    it('passes over the authors it is told to ignore — an anchor sits on exactly its passage', () => {
        const anchor = annotation({ id: 'u-ANCHOR01', authorName: 'AlphainZ Chat' });
        expect(annotationOnPassage([anchor], passage, new Set(['AlphainZ Chat']))).toBeNull();
        expect(annotationOnPassage([anchor, annotation()], passage, new Set(['AlphainZ Chat']))?.id).toBe('u-EXIST001');
    });

    it("counts the user's own highlight too", () => {
        expect(annotationOnPassage([annotation({ authorName: '' })], passage)?.id).toBe('u-EXIST001');
    });

    it('finds the highlight under a quote of part of its sentence, and not its twin elsewhere', () => {
        const here = annotation({ rects: SENTENCE_LINES });
        const twin = annotation({ id: 'u-TWIN0001', rects: [[72, 400, 540, 412], [72, 414, 300, 426]] });
        const quote = { pageIndex: 1, text: 'finite nectar supply', rects: SENTENCE_LINES };
        expect(annotationOnPassage([twin, here], quote)?.id).toBe('u-EXIST001');
        expect(annotationOnPassage([twin], { ...passage, rects: SENTENCE_LINES })).toBeNull();
    });
});
