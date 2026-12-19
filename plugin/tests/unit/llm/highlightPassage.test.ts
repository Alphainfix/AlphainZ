/**
 * The conversation's side of "one passage, one highlight": a proposal still
 * waiting for the same passage, and what the model is told when the passage
 * already has a highlight. Whether two highlights mark one passage is tested
 * with `passageMatch`.
 */
import { describe, expect, it } from 'vitest';

import type { PassageAnnotation } from '../../../src/services/annotations/passageMatch';
import {
    alreadyHighlightedMessage,
    waitingProposalsOnPassage,
    type ProposalRecord,
} from '../../../src/services/llm/highlightPassage';

const SENTENCE = 'Foraging distance is limited by the colony\'s ﬁnite nectar supply in late summer.';

/** The sentence's two lines as extraction boxes (the frame proposals keep). */
const SENTENCE_BOXES = [{ l: 72, t: 100, r: 540, b: 112 }, { l: 72, t: 114, r: 300, b: 126 }];
const asRects = (boxes: Array<{ l: number; t: number; r: number; b: number }>) => boxes.map((box) => [box.l, box.t, box.r, box.b]);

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

describe('waitingProposalsOnPassage', () => {
    const target = { library_id: 1, library_ref: 'u', zotero_key: 'ATTACH01' };
    const passage = { pageIndex: 1, text: SENTENCE };
    const proposal = (over: Partial<ProposalRecord> = {}, item: Record<string, unknown> = {}): ProposalRecord => ({
        id: 'local-action-1',
        action_type: 'create_highlight_annotations',
        status: 'pending',
        proposed_data: {
            resolved_ref: { library_id: 1, library_ref: 'u', zotero_key: 'ATTACH01' },
            items: [{ text: SENTENCE, page_locations: [{ page_idx: 1, boxes: [] }], ...item }],
        },
        ...over,
    });

    it('finds a waiting proposal for the same passage on the same attachment', () => {
        expect(waitingProposalsOnPassage([proposal()], target, passage).map((p) => p.id)).toEqual(['local-action-1']);
    });

    it('leaves decided proposals, other actions, other attachments and other passages alone', () => {
        expect(waitingProposalsOnPassage([proposal({ status: 'applied' })], target, passage)).toEqual([]);
        expect(waitingProposalsOnPassage([proposal({ action_type: 'create_note_annotations' })], target, passage)).toEqual([]);
        expect(waitingProposalsOnPassage([proposal({
            proposed_data: { resolved_ref: { library_id: 1, library_ref: 'u', zotero_key: 'OTHER001' }, items: [{ text: SENTENCE, page_locations: [{ page_idx: 1 }] }] },
        })], target, passage)).toEqual([]);
        expect(waitingProposalsOnPassage([proposal({}, { page_locations: [{ page_idx: 4 }] })], target, passage)).toEqual([]);
        expect(waitingProposalsOnPassage([proposal({}, { text: 'Another sentence entirely, about wing wear.' })], target, passage)).toEqual([]);
    });

    it('matches on the library reference when both sides have one', () => {
        const other = proposal({
            proposed_data: { resolved_ref: { library_id: 1, library_ref: 'g123', zotero_key: 'ATTACH01' }, items: [{ text: SENTENCE, page_locations: [{ page_idx: 1 }] }] },
        });
        expect(waitingProposalsOnPassage([other], target, passage)).toEqual([]);
    });

    it('finds the waiting proposal for a sentence under a later quote of half of it', () => {
        // The locator proposal covers the sentence; a quote of half of it lands on the same boxes.
        const waiting = proposal({}, { page_locations: [{ page_idx: 1, boxes: SENTENCE_BOXES }] });
        const quote = { pageIndex: 1, text: 'the colony\'s finite nectar supply', rects: asRects(SENTENCE_BOXES) };
        expect(waitingProposalsOnPassage([waiting], target, quote).map((p) => p.id)).toEqual(['local-action-1']);
    });

    it('finds a waiting quote of half a sentence under a later proposal of the whole sentence', () => {
        const waiting = proposal({}, { text: 'finite nectar supply', page_locations: [{ page_idx: 1, boxes: SENTENCE_BOXES }] });
        expect(waitingProposalsOnPassage([waiting], target, { ...passage, rects: asRects(SENTENCE_BOXES) }).map((p) => p.id))
            .toEqual(['local-action-1']);
    });

    it('leaves a proposal for the same words elsewhere on the page alone', () => {
        const elsewhere = [{ l: 72, t: 400, r: 540, b: 412 }, { l: 72, t: 414, r: 300, b: 426 }];
        const waiting = proposal({}, { page_locations: [{ page_idx: 1, boxes: elsewhere }] });
        expect(waitingProposalsOnPassage([waiting], target, { ...passage, rects: asRects(SENTENCE_BOXES) })).toEqual([]);
    });

    it('looks at every page a proposal spans', () => {
        // A sentence that runs over a page break has a location on each page.
        const spanning = proposal({}, {
            page_locations: [{ page_idx: 0, boxes: [{ l: 72, t: 700, r: 540, b: 712 }] }, { page_idx: 1, boxes: SENTENCE_BOXES }],
        });
        expect(waitingProposalsOnPassage([spanning], target, { ...passage, rects: asRects(SENTENCE_BOXES) }).map((p) => p.id))
            .toEqual(['local-action-1']);
    });
});

describe('alreadyHighlightedMessage', () => {
    it('names the highlight and the call that changes it', () => {
        const message = alreadyHighlightedMessage(annotation(), { byAssistant: true, colour: 'yellow' });
        expect(message).toContain('This passage already has a highlight: u-EXIST001 (yellow, made by you earlier, comment “Key limit on foraging.”)');
        expect(message).toContain('Nothing was written.');
        expect(message).toContain('`edit_annotations` with annotation_ids ["u-EXIST001"]');
    });

    it("says when it is the user's own, and leaves changing it to the user", () => {
        const message = alreadyHighlightedMessage(annotation({ comment: '' }), { byAssistant: false, colour: null });
        expect(message).toContain("(the user's own, no comment)");
        expect(message).toContain('leave it as it is unless they asked you to change it');
        expect(message).toContain('If they did ask, call `edit_annotations` with annotation_ids ["u-EXIST001"]');
        expect(alreadyHighlightedMessage(annotation(), { byAssistant: true })).not.toContain('leave it as it is');
    });

    it('clips a long comment', () => {
        const message = alreadyHighlightedMessage(annotation({ comment: 'word '.repeat(80) }), { byAssistant: true });
        expect(message).toMatch(/comment “(word ){20,}[^”]*…”/);
        expect(message.length).toBeLessThan(500);
    });
});
