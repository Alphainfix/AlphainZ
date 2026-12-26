/**
 * Collections and Sources in the preamble of the user message: the collection
 * selected in the library pane is what "this collection" means, and the
 * Sources set in the composer are what the searches cover.
 */
import { describe, expect, it } from 'vitest';

import { describePromptContext } from '@beaver/agent-llm/runRequestToMessages';

const selectedAbc = {
    collection_key: 'COLLABCD',
    name: 'abc',
    library_id: 1,
    library_ref: 'u',
    item_count: 3,
    subcollection_count: 0,
};

const sourceAbc = {
    library_id: 1,
    library_ref: 'u',
    zotero_key: 'COLLABCD',
    name: 'abc',
};

describe('describePromptContext: collections', () => {
    it('names the selected collection, its key and its size', () => {
        const note = describePromptContext({
            content: 'can you list the papers in this collection?',
            application_state: { current_collection: selectedAbc, current_collections: [selectedAbc] },
        });
        expect(note).toContain('Selected in the library, which is what "this collection" refers to:');
        expect(note).toContain('- collection "abc" — collection_key COLLABCD, 3 items');
        expect(note).toContain('`list_items` with a collection_key');
    });

    it('gives the key bare, never shaped like an item id', () => {
        const note = describePromptContext({
            content: 'x',
            application_state: { current_collections: [selectedAbc] },
        })!;
        expect(note).not.toContain('u-COLLABCD');
    });

    it('names the subcollections of a parent whose own items read 0', () => {
        const note = describePromptContext({
            content: 'x',
            application_state: {
                current_collections: [{ ...selectedAbc, item_count: 0, subcollection_count: 4 }],
            },
        });
        expect(note).toContain('collection_key COLLABCD, 0 items, 4 subcollections');
    });

    it('lists several selected collections once each', () => {
        const other = { ...selectedAbc, collection_key: 'ZZZZ2222', name: 'def', item_count: 1 };
        const note = describePromptContext({
            content: 'x',
            application_state: { current_collections: [selectedAbc, other, selectedAbc] },
        })!;
        expect(note).toContain('which is what "these collections" refers to:');
        expect(note.match(/COLLABCD/g)).toHaveLength(1);
        expect(note).toContain('- collection "def" — collection_key ZZZZ2222, 1 item');
    });

    it('falls back to the single selected collection when the list is missing', () => {
        const note = describePromptContext({
            content: 'x',
            application_state: { current_collection: selectedAbc },
        });
        expect(note).toContain('collection_key COLLABCD');
    });

    it('names an attached collection by its key rather than as an item', () => {
        const note = describePromptContext({
            content: 'summarize this',
            attachments: [{ type: 'collection', library_id: 1, library_ref: 'u', zotero_key: 'COLLABCD', name: 'abc' }],
        })!;
        expect(note).toContain('- collection "abc" — collection_key COLLABCD');
        expect(note).not.toContain('[u-COLLABCD]');
        expect(note).toContain('`list_items` with a collection_key');
    });

    it('stays silent when no collection is selected, attached or set as a Source', () => {
        expect(describePromptContext({ content: 'hi' })).toBeNull();
        expect(describePromptContext({
            content: 'hi',
            application_state: { current_collections: [] },
            filters: { libraries: null, collections: null, tags: null },
        })).toBeNull();
    });
});

describe('describePromptContext: Sources', () => {
    it('lists the Sources and says the searches keep to them', () => {
        const note = describePromptContext({
            content: 'what do these papers say about pollination?',
            filters: { libraries: null, collections: [sourceAbc], tags: null },
        })!;
        expect(note).toContain('The user set these Sources for this chat. Searches of the library cover only them');
        expect(note).toContain('`whole_library: true`');
        expect(note).toContain('- collection "abc" — collection_key COLLABCD');
        expect(note).toContain('`list_items` with a collection_key');
    });

    it('names a library Source with its id, and tag Sources by name', () => {
        const note = describePromptContext({
            content: 'x',
            filters: {
                libraries: [{ library_id: 5, name: 'Lab group', library_ref: 'g500' }],
                collections: null,
                tags: [{ id: 9, tag: 'to read', libraryId: 1, type: 0, color: '' }],
            },
        })!;
        expect(note).toContain('- library "Lab group" — library_id 5');
        expect(note).toContain('- tag "to read"');
        expect(note).not.toContain('`list_items` with a collection_key');
    });

    it('keeps the selected collection and the Sources apart', () => {
        const note = describePromptContext({
            content: 'list this collection',
            application_state: { current_collections: [selectedAbc] },
            filters: { libraries: null, collections: [sourceAbc], tags: null },
        })!;
        const selectedAt = note.indexOf('Selected in the library');
        const sourcesAt = note.indexOf('The user set these Sources');
        expect(selectedAt).toBeGreaterThanOrEqual(0);
        expect(sourcesAt).toBeGreaterThan(selectedAt);
        expect(note.match(/`list_items` with a collection_key/g)).toHaveLength(1);
    });

    it('renders the same text every time, so a replayed turn is unchanged', () => {
        const prompt = {
            content: 'x',
            application_state: { current_collections: [selectedAbc] },
            filters: { libraries: null, collections: [sourceAbc], tags: [{ id: 1, tag: 't', libraryId: 1, type: 0, color: '' }] },
        };
        expect(describePromptContext(prompt)).toBe(describePromptContext(structuredClone(prompt)));
    });
});
