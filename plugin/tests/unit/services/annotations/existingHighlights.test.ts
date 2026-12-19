/**
 * The write refuses a highlight on a passage that already has one.
 *
 * Checked when a proposal is made too, but a proposal can still be applied
 * after another one for the same passage was written — two conversations about
 * one paper, a card the user applies after a later one replaced it — so the
 * check that cannot be missed is the one every highlight passes through.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/services/agentDataProvider/utils', () => ({
    getAttachmentFileStatus: vi.fn(),
}));

import { createHighlightAnnotation } from '../../../../src/services/annotations/createAnnotation';
import {
    HighlightExistsError,
    highlightsOnAttachment,
    refuseHighlightOnHighlight,
} from '../../../../src/services/annotations/existingHighlights';
import { ALPHAIN_ANCHOR_AUTHOR } from '../../../../src/constants/annotations';
import { CoordOrigin } from '@beaver/agent-core/types/citations';
import type { PageGeometry } from '@beaver/agent-core/extract/types';

const geometry: PageGeometry = { viewBox: [0, 0, 400, 600], width: 400, height: 600, rotation: 0 };

/** One line of text as the extraction boxes it, and where Zotero stores it on this page. */
const LINE_BOX = { l: 10, t: 20, r: 310, b: 32, coord_origin: CoordOrigin.TOPLEFT };
const LINE_RECT = [10, 568, 310, 580];
const SENTENCE = 'The waggle dance tells nestmates how far away the food source lies.';

let constructed: MockAnnotationItem[] = [];

class MockAnnotationItem {
    key = 'NEWANNOT';
    tags: string[] = [];
    saveTx = vi.fn(async () => {});
    save = vi.fn(async () => {});
    constructor(public readonly itemType: string) {
        constructed.push(this);
    }
    addTag(tag: string): void {
        this.tags.push(tag);
    }
}

const onFile = (over: Record<string, unknown> = {}) => ({
    libraryID: 1,
    key: 'EXIST001',
    annotationType: 'highlight',
    annotationPosition: JSON.stringify({ pageIndex: 0, rects: [LINE_RECT] }),
    annotationText: SENTENCE,
    annotationAuthorName: 'AlphainZ',
    annotationColor: '#ffd400',
    annotationComment: 'The distance.',
    ...over,
});

function attachment(annotations: () => any[]) {
    return {
        isPDFAttachment: () => true,
        libraryID: 1,
        id: 42,
        key: 'ATTACH01',
        getFilePathAsync: vi.fn().mockResolvedValue('/local/bee.pdf'),
        getAnnotations: vi.fn(annotations),
    } as unknown as Zotero.Item;
}

let previousZotero: any;

beforeEach(() => {
    constructed = [];
    previousZotero = (globalThis as any).Zotero;
    (globalThis as any).Zotero = {
        ...previousZotero,
        Item: MockAnnotationItem,
        DB: { inTransaction: () => false },
        Prefs: { get: vi.fn() },
        Items: { loadDataTypes: vi.fn().mockResolvedValue(undefined) },
        Libraries: { userLibraryID: 1 },
        Groups: { getGroupIDFromLibraryID: () => false },
        AlphainZ: { documentCache: { getMetadata: vi.fn().mockResolvedValue({ pages: [geometry] }) } },
    };
});

afterEach(() => {
    (globalThis as any).Zotero = previousZotero;
});

describe('highlightsOnAttachment', () => {
    it('reads each annotation as the check compares them', async () => {
        expect(await highlightsOnAttachment(attachment(() => [onFile()]))).toEqual([{
            id: 'u-EXIST001',
            type: 'highlight',
            pageIndex: 0,
            rects: [LINE_RECT],
            text: SENTENCE,
            authorName: 'AlphainZ',
            color: '#ffd400',
            comment: 'The distance.',
        }]);
    });

    it('leaves out highlights the user cannot change', async () => {
        const embedded = onFile({ key: 'EMBEDDED', annotationIsExternal: true, annotationAuthorName: 'Jane Doe' });
        const colleagues = onFile({ key: 'COLLEAGU', annotationAuthorName: '', isEditable: () => false });
        const unsure = onFile({ key: 'UNSURE01', isEditable: () => { throw new Error('not loaded'); } });
        const read = await highlightsOnAttachment(attachment(() => [embedded, colleagues, unsure, onFile()]));
        expect(read.map((annotation) => annotation.id)).toEqual(['u-UNSURE01', 'u-EXIST001']);
    });

    it('reads an unreadable position as on no page', async () => {
        const [annotation] = await highlightsOnAttachment(attachment(() => [onFile({ annotationPosition: '{not json' })]));
        expect(annotation).toMatchObject({ pageIndex: null, rects: null });
    });

    it('answers nothing, without throwing, when the annotations cannot be read', async () => {
        (Zotero as any).Items.loadDataTypes = vi.fn().mockRejectedValue(new Error('database is locked'));
        expect(await highlightsOnAttachment(attachment(() => [onFile()]))).toEqual([]);
        expect(await highlightsOnAttachment({ isPDFAttachment: () => true } as any)).toEqual([]);
    });
});

describe('refuseHighlightOnHighlight', () => {
    const passage = { pageIndex: 0, text: SENTENCE, rects: [LINE_RECT] };

    it('names the highlight already on the passage', async () => {
        const refusal = await refuseHighlightOnHighlight(attachment(() => [onFile()]), passage).catch((error) => error);
        expect(refusal).toBeInstanceOf(HighlightExistsError);
        expect(refusal.code).toBe('already_highlighted');
        expect(refusal.message).toBe('This passage already has a highlight, u-EXIST001; a second one was not added on top of it.');
    });

    it('lets a highlight through beside the anchor a selection conversation leaves', async () => {
        await expect(refuseHighlightOnHighlight(
            attachment(() => [onFile({ annotationAuthorName: ALPHAIN_ANCHOR_AUTHOR })]),
            passage,
        )).resolves.toBeUndefined();
    });

    it('lets a highlight through on the next line, and on another page', async () => {
        await expect(refuseHighlightOnHighlight(
            attachment(() => [onFile({ annotationPosition: JSON.stringify({ pageIndex: 0, rects: [[10, 552, 310, 564]] }) })]),
            passage,
        )).resolves.toBeUndefined();
        await expect(refuseHighlightOnHighlight(
            attachment(() => [onFile({ annotationPosition: JSON.stringify({ pageIndex: 3, rects: [LINE_RECT] }) })]),
            passage,
        )).resolves.toBeUndefined();
    });
});

describe('createHighlightAnnotation', () => {
    const input = { pageIndex: 0, boxes: [LINE_BOX], text: SENTENCE, comment: 'English comment' };

    it('refuses a passage that already has a highlight, before writing anything', async () => {
        await expect(createHighlightAnnotation(attachment(() => [onFile()]), input))
            .rejects.toThrow(HighlightExistsError);
        expect(constructed).toHaveLength(0);
    });

    it('compares where the highlight lands, not the words that asked for it', async () => {
        // A quote of part of the line still highlights the line.
        await expect(createHighlightAnnotation(attachment(() => [onFile()]), { ...input, text: 'how far away' }))
            .rejects.toThrow(/already has a highlight, u-EXIST001/);
        expect(constructed).toHaveLength(0);
    });

    it('writes the highlight where the passage has none', async () => {
        const elsewhere = onFile({ annotationPosition: JSON.stringify({ pageIndex: 0, rects: [[10, 300, 310, 312]] }) });
        await expect(createHighlightAnnotation(attachment(() => [elsewhere]), input))
            .resolves.toMatchObject({ zotero_key: 'NEWANNOT' });
        expect(constructed).toHaveLength(1);
    });

    it('writes beside a highlight the user cannot change', async () => {
        const embedded = onFile({ annotationIsExternal: true, annotationAuthorName: 'Jane Doe' });
        await expect(createHighlightAnnotation(attachment(() => [embedded]), input))
            .resolves.toMatchObject({ zotero_key: 'NEWANNOT' });
        expect(constructed).toHaveLength(1);
    });

    it('writes a paragraph boxed whole, where the user highlighted one of its lines', async () => {
        // An extraction that cannot split a paragraph gives one box for all of it.
        const paragraph = { ...input, boxes: [{ ...LINE_BOX, b: 56 }], text: 'The whole paragraph.' };
        await expect(createHighlightAnnotation(attachment(() => [onFile()]), paragraph))
            .resolves.toMatchObject({ zotero_key: 'NEWANNOT' });
        expect(constructed).toHaveLength(1);
    });

    it('writes on top when the caller says to', async () => {
        await createHighlightAnnotation(attachment(() => [onFile()]), input, { allowOnExistingHighlight: true });
        expect(constructed).toHaveLength(1);
    });
});
