/**
 * The Sources set in the composer limit the library searches: which filters the
 * item searches run with, when the model may widen a search, and which PDFs the
 * passage and figure searches cover.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCollectionScopeItemIds = vi.hoisted(() => vi.fn(async (_collections: any[]) => [] as number[]));
vi.mock('../../../src/services/agentDataProvider/utils', () => ({ getCollectionScopeItemIds }));

import {
    candidatesWithinSources,
    scopedItemSearchArgs,
    SOURCES_SEARCHED,
    sourceScopeFromFilters,
    withSourceScope,
    type SourceScope,
} from '../../../react/atoms/sourceScope';

const zotero = (globalThis as any).Zotero;

/** Collections by `libraryId/key`, with Zotero ids. */
const collections = new Map<string, { id: number; libraryID: number; key: string }>([
    ['1/COLLAAAA', { id: 11, libraryID: 1, key: 'COLLAAAA' }],
    ['5/COLLBBBB', { id: 55, libraryID: 5, key: 'COLLBBBB' }],
]);
/** Items by Zotero id. */
const itemsById = new Map<number, { libraryID: number; key: string }>([
    [101, { libraryID: 1, key: 'PAPER001' }],
    [102, { libraryID: 1, key: 'LOOSEPDF' }],
]);
let taggedRows: Array<{ libraryId: number; names: string[]; keys: string[] }>;

beforeEach(() => {
    vi.clearAllMocks();
    taggedRows = [];
    zotero.Collections = {
        getIDFromLibraryAndKey: vi.fn((libraryId: number, key: string) => collections.get(`${libraryId}/${key}`)?.id ?? false),
        getByLibraryAndKey: vi.fn((libraryId: number, key: string) => collections.get(`${libraryId}/${key}`) ?? false),
    };
    zotero.Items = {
        getLibraryAndKeyFromID: vi.fn((id: number) => itemsById.get(id) ?? false),
    };
    zotero.DB = {
        queryAsync: vi.fn(async (_sql: string, params: any[], options: any) => {
            const [libraryId, ...names] = params;
            for (const row of taggedRows) {
                if (row.libraryId !== libraryId || !row.names.some((name) => names.includes(name))) continue;
                for (const key of row.keys) options.onRow({ getResultByIndex: () => key });
            }
        }),
    };
});

describe('sourceScopeFromFilters', () => {
    it('is null when the message sets no Source', () => {
        expect(sourceScopeFromFilters(undefined)).toBeNull();
        expect(sourceScopeFromFilters({ libraries: null, collections: null, tags: null })).toBeNull();
        expect(sourceScopeFromFilters({ libraries: [], collections: [], tags: [] })).toBeNull();
    });

    it('reads libraries, collections and tags, each once', () => {
        const scope = sourceScopeFromFilters({
            libraries: [{ library_id: 5, name: 'Lab' }, { library_id: 5, name: 'Lab' }],
            collections: [
                { library_id: 1, library_ref: 'u', zotero_key: 'COLLAAAA', name: 'a' },
                { library_id: 1, library_ref: 'u', zotero_key: 'COLLAAAA', name: 'a' },
            ],
            tags: [{ id: 3, tag: 'ml', libraryId: 1, type: 0, color: '' }, { id: 3, tag: 'ml', libraryId: 1, type: 0, color: '' }],
        });
        expect(scope).toEqual({
            libraryIds: [5],
            collections: [{ libraryId: 1, libraryRef: 'u', key: 'COLLAAAA' }],
            tags: [{ name: 'ml', libraryId: 1 }],
        });
    });

    it('skips entries it cannot address', () => {
        expect(sourceScopeFromFilters({
            libraries: [{ name: 'no id' }],
            collections: [{ library_id: 1, name: 'no key' }],
            tags: [{ tag: 'no library' }],
        })).toBeNull();
    });
});

describe('scopedItemSearchArgs', () => {
    const none: SourceScope = { libraryIds: [], collections: [], tags: [] };

    it('searches a library Source in place of the model’s own libraries', () => {
        const args = scopedItemSearchArgs({ topic_query: 'climate adaptation', libraries_filter: ['u'], whole_library: false }, { ...none, libraryIds: [5] });
        expect(args).toEqual({ topic_query: 'climate adaptation', libraries_filter: [5] });
    });

    it('passes collection Sources by id, and a missing one by reference so the search reports it', () => {
        const args = scopedItemSearchArgs({ title_query: 'x', year_min: 2020 }, {
            ...none,
            collections: [
                { libraryId: 1, libraryRef: 'u', key: 'COLLAAAA' },
                { libraryId: 5, libraryRef: 'g500', key: 'GONE0000' },
            ],
        });
        expect(args).toEqual({ title_query: 'x', year_min: 2020, collections_filter: [11, 'g500-GONE0000'] });
    });

    it('matches tag Sources in the libraries they were picked in', () => {
        const args = scopedItemSearchArgs({ topic_query: 'x', tags_filter: ['other'] }, {
            ...none,
            tags: [{ name: 'ml', libraryId: 1 }, { name: 'ml', libraryId: 5 }, { name: 'cv', libraryId: 1 }],
        });
        expect(args).toEqual({ topic_query: 'x', tags_filter: ['ml', 'cv'], libraries_filter: [1, 5] });
    });
});

describe('withSourceScope', () => {
    const scope: SourceScope = { libraryIds: [], collections: [{ libraryId: 1, libraryRef: 'u', key: 'COLLAAAA' }], tags: [] };

    it('keeps an item search to the Sources and says so in the result', async () => {
        const dispatch = vi.fn(async () => ({ items: [] }));
        const result = await withSourceScope(dispatch, scope)('item_search_by_topic', { topic_query: 'x' }, { toolCallId: 't1' });
        expect(dispatch).toHaveBeenCalledWith('item_search_by_topic', { topic_query: 'x', collections_filter: [11] }, { toolCallId: 't1' });
        expect(result).toEqual({ scope: SOURCES_SEARCHED, items: [] });
    });

    it('searches the whole library when the model asks', async () => {
        const dispatch = vi.fn(async () => ({ items: [] }));
        const args = { title_query: 'x', whole_library: true };
        const result = await withSourceScope(dispatch, scope)('item_search_by_metadata', args, { toolCallId: 't1' });
        expect(dispatch).toHaveBeenCalledWith('item_search_by_metadata', args, { toolCallId: 't1' });
        expect(result).toEqual({ items: [] });
    });

    it('passes a search through untouched when no Source is set', async () => {
        const dispatch = vi.fn(async () => ({ items: [] }));
        const given = { topic_query: 'x', whole_library: false };
        const result = await withSourceScope(dispatch, null)('item_search_by_topic', given, { toolCallId: 't1' });
        expect(dispatch.mock.calls[0][1]).toBe(given);
        expect(result).toEqual({ items: [] });
    });

    it('leaves every other tool alone', async () => {
        const dispatch = vi.fn(async () => 'ok');
        const args = { collection_key: 'COLLBBBB' };
        await withSourceScope(dispatch, scope)('list_items', args, { toolCallId: 't1' });
        expect(dispatch).toHaveBeenCalledWith('list_items', args, { toolCallId: 't1' });
    });

    it('does not change the arguments the model sent, which the run keeps', async () => {
        const dispatch = vi.fn(async () => ({ items: [] }));
        const args = { topic_query: 'x', whole_library: false };
        await withSourceScope(dispatch, scope)('item_search_by_topic', args, { toolCallId: 't1' });
        expect(args).toEqual({ topic_query: 'x', whole_library: false });
    });
});

describe('candidatesWithinSources', () => {
    const candidates = [
        { libraryId: 1, attachmentKey: 'PDF00001', parentKey: 'PAPER001' },
        { libraryId: 1, attachmentKey: 'LOOSEPDF', parentKey: null },
        { libraryId: 1, attachmentKey: 'PDF00003', parentKey: 'PAPER003' },
        { libraryId: 5, attachmentKey: 'PDF00005', parentKey: 'PAPER005' },
    ];

    it('keeps a library Source’s PDFs', async () => {
        const within = await candidatesWithinSources(candidates, { libraryIds: [5], collections: [], tags: [] });
        expect(within.map((c) => c.attachmentKey)).toEqual(['PDF00005']);
    });

    it('keeps the PDFs of papers in a collection Source, and standalone PDFs filed there', async () => {
        getCollectionScopeItemIds.mockResolvedValueOnce([101, 102]);
        const within = await candidatesWithinSources(candidates, {
            libraryIds: [],
            collections: [{ libraryId: 1, libraryRef: 'u', key: 'COLLAAAA' }],
            tags: [],
        });
        expect(getCollectionScopeItemIds).toHaveBeenCalledWith([collections.get('1/COLLAAAA')]);
        expect(within.map((c) => c.attachmentKey)).toEqual(['PDF00001', 'LOOSEPDF']);
    });

    it('keeps nothing when the collection is gone', async () => {
        const within = await candidatesWithinSources(candidates, {
            libraryIds: [],
            collections: [{ libraryId: 1, libraryRef: 'u', key: 'GONE0000' }],
            tags: [],
        });
        expect(within).toEqual([]);
        expect(getCollectionScopeItemIds).not.toHaveBeenCalled();
    });

    it('keeps PDFs whose paper, or which themselves, carry a tag Source in its own library', async () => {
        taggedRows = [
            { libraryId: 1, names: ['ml'], keys: ['PAPER003', 'LOOSEPDF'] },
            { libraryId: 5, names: ['ml'], keys: ['PAPER005'] },
        ];
        const within = await candidatesWithinSources(candidates, {
            libraryIds: [],
            collections: [],
            tags: [{ name: 'ml', libraryId: 1 }],
        });
        expect(within.map((c) => c.attachmentKey)).toEqual(['LOOSEPDF', 'PDF00003']);
        const [sql, params] = zotero.DB.queryAsync.mock.calls[0];
        expect(sql).toContain('items.libraryID = ?');
        expect(params).toEqual([1, 'ml']);
    });
});
