/**
 * The Sources set in the composer — a library, collections or tags — and how
 * they limit the library searches.
 *
 * With Sources set, the four searches over the library (`item_search_by_topic`,
 * `item_search_by_metadata`, `search_library_fulltext`,
 * `search_library_figures`) cover only them. The model widens a search with
 * `whole_library: true`, which the tools offer for when the user asks to look
 * further. Reading a paper, listing a collection and the user's highlights are
 * not searches of the library and are left alone.
 *
 * The scope is applied here, not left to the prompt, so it holds whatever
 * arguments the model passes; the prompt only tells the model it is there.
 */

import type { ToolDispatcher } from '@beaver/agent-llm/agentLoop';
import type { FulltextCandidate } from '@beaver/agent-llm/fulltextIndexer';
import { getCollectionScopeItemIds } from '../../src/services/agentDataProvider/utils';

export interface SourceCollection {
    libraryId: number;
    libraryRef: string | null;
    key: string;
}

export interface SourceTag {
    name: string;
    /** The library the tag was picked in. */
    libraryId: number;
}

/** The Sources one question was asked with. Kinds that are set narrow together. */
export interface SourceScope {
    libraryIds: number[];
    collections: SourceCollection[];
    tags: SourceTag[];
}

/** The two item searches, whose handlers take the scope as filters. */
const ITEM_SEARCHES = new Set(['item_search_by_topic', 'item_search_by_metadata']);

/** Said with every result a scope narrowed, so an empty one is not read as the library's. */
export const SOURCES_SEARCHED = 'Only the Sources the user set for this chat were searched, not the whole library.';

/** What a passage or figure search says when the Sources hold no PDF at all. */
export const NO_PDF_IN_SOURCES =
    'The Sources the user set for this chat hold no PDF, so there was nothing to search. Say so; '
    + 'search the whole library (whole_library: true) only if the user asks.';

/**
 * The Sources a message carries (`user_prompt.filters`), or null when it sets
 * none. The composer has already dropped Sources in excluded libraries.
 */
export function sourceScopeFromFilters(filters: unknown): SourceScope | null {
    const value = (filters ?? {}) as Record<string, unknown>;
    const list = (field: string): any[] => (Array.isArray(value[field]) ? (value[field] as any[]) : []);

    const libraryIds = [...new Set(
        list('libraries')
            .map((library) => library?.library_id)
            .filter((id): id is number => typeof id === 'number' && Number.isInteger(id)),
    )];
    const collections: SourceCollection[] = [];
    for (const collection of list('collections')) {
        const key = collection?.zotero_key ?? collection?.collection_key;
        if (typeof collection?.library_id !== 'number' || typeof key !== 'string' || !key) continue;
        if (collections.some((seen) => seen.libraryId === collection.library_id && seen.key === key)) continue;
        collections.push({
            libraryId: collection.library_id,
            libraryRef: typeof collection.library_ref === 'string' && collection.library_ref ? collection.library_ref : null,
            key,
        });
    }
    const tags: SourceTag[] = [];
    for (const tag of list('tags')) {
        if (typeof tag?.tag !== 'string' || !tag.tag || typeof tag.libraryId !== 'number') continue;
        if (tags.some((seen) => seen.libraryId === tag.libraryId && seen.name === tag.tag)) continue;
        tags.push({ name: tag.tag, libraryId: tag.libraryId });
    }

    if (libraryIds.length === 0 && collections.length === 0 && tags.length === 0) return null;
    return { libraryIds, collections, tags };
}

/**
 * The arguments an item search runs with under the Sources.
 *
 * Each kind of Source replaces the model's own filter of that kind; the other
 * filters stay and narrow further. A tag is matched in the library it was
 * picked in. A collection that no longer exists is passed by its reference so
 * the search reports it missing instead of covering everything.
 */
export function scopedItemSearchArgs(args: Record<string, unknown>, scope: SourceScope): Record<string, unknown> {
    const scoped: Record<string, unknown> = { ...args };
    delete scoped.whole_library;
    if (scope.collections.length > 0) {
        scoped.collections_filter = scope.collections.map((collection) => {
            const id = Zotero.Collections.getIDFromLibraryAndKey(collection.libraryId, collection.key);
            return typeof id === 'number' ? id : `${collection.libraryRef ?? collection.libraryId}-${collection.key}`;
        });
    }
    if (scope.tags.length > 0) {
        scoped.tags_filter = [...new Set(scope.tags.map((tag) => tag.name))];
    }
    if (scope.libraryIds.length > 0) {
        scoped.libraries_filter = [...scope.libraryIds];
    } else if (scope.tags.length > 0) {
        scoped.libraries_filter = [...new Set(scope.tags.map((tag) => tag.libraryId))];
    }
    return scoped;
}

/**
 * The item searches, kept to the Sources unless the model asks for the whole
 * library. The request builder drops `whole_library` (`RUN_OPTIONS`), so the
 * handlers never see it.
 */
export function withSourceScope(dispatch: ToolDispatcher, scope: SourceScope | null): ToolDispatcher {
    return async (name, args, context) => {
        const given = (args ?? {}) as Record<string, unknown>;
        if (!scope || !ITEM_SEARCHES.has(name) || given.whole_library === true) return dispatch(name, args, context);
        const result = await dispatch(name, scopedItemSearchArgs(given, scope), context);
        return result && typeof result === 'object' && !Array.isArray(result)
            ? { scope: SOURCES_SEARCHED, ...(result as Record<string, unknown>) }
            : result;
    };
}

/** `libraryId/key` of every item the given ids point to. */
function itemKeys(itemIds: number[]): Set<string> {
    const keys = new Set<string>();
    for (const id of itemIds) {
        const found = Zotero.Items.getLibraryAndKeyFromID(id);
        if (found) keys.add(`${found.libraryID}/${found.key}`);
    }
    return keys;
}

/** `libraryId/key` of the items that carry one of the tags, in the tag's own library. */
async function taggedItemKeys(tags: SourceTag[]): Promise<Set<string>> {
    const byLibrary = new Map<number, string[]>();
    for (const tag of tags) byLibrary.set(tag.libraryId, [...(byLibrary.get(tag.libraryId) ?? []), tag.name]);
    const keys = new Set<string>();
    for (const [libraryId, names] of byLibrary) {
        for (let i = 0; i < names.length; i += 500) {
            const chunk = names.slice(i, i + 500);
            await Zotero.DB.queryAsync(
                `SELECT items.key
                 FROM items
                 JOIN itemTags ON itemTags.itemID = items.itemID
                 JOIN tags ON tags.tagID = itemTags.tagID
                 WHERE items.libraryID = ? AND tags.name IN (${chunk.map(() => '?').join(', ')})`,
                [libraryId, ...chunk],
                {
                    onRow: (row: any) => {
                        keys.add(`${libraryId}/${row.getResultByIndex(0)}`);
                    },
                },
            );
        }
    }
    return keys;
}

/**
 * The PDFs among `candidates` that lie within the Sources.
 *
 * A PDF is in a collection or carries a tag when its paper does, or, for a PDF
 * with no paper, when it does itself. A collection includes its subcollections,
 * as in the item searches.
 */
export async function candidatesWithinSources(
    candidates: FulltextCandidate[],
    scope: SourceScope,
): Promise<FulltextCandidate[]> {
    const holds = (keys: Set<string>, candidate: FulltextCandidate) =>
        (candidate.parentKey !== null && keys.has(`${candidate.libraryId}/${candidate.parentKey}`))
        || keys.has(`${candidate.libraryId}/${candidate.attachmentKey}`);

    let within = candidates;
    if (scope.libraryIds.length > 0) {
        const libraries = new Set(scope.libraryIds);
        within = within.filter((candidate) => libraries.has(candidate.libraryId));
    }
    if (scope.collections.length > 0 && within.length > 0) {
        const collections = scope.collections
            .map((collection) => Zotero.Collections.getByLibraryAndKey(collection.libraryId, collection.key))
            .filter((collection): collection is Zotero.Collection => !!collection);
        const keys = collections.length > 0 ? itemKeys(await getCollectionScopeItemIds(collections)) : new Set<string>();
        within = within.filter((candidate) => holds(keys, candidate));
    }
    if (scope.tags.length > 0 && within.length > 0) {
        const keys = await taggedItemKeys(scope.tags);
        within = within.filter((candidate) => holds(keys, candidate));
    }
    return within;
}
