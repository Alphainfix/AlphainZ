/**
 * Collection context reaching the model.
 *
 * The bug this pins: a question asked with a collection selected — or set as
 * a chat Source — arrived with no collection attached. The selection was
 * captured, travelled as far as `application_state.current_collections` /
 * `filters.collections`, and was then dropped by the prompt builder, so
 * "list the papers in this collection" was answered with "no collection was
 * named", a `list_collections` call, and a popup asking the user to pick the
 * collection they had already picked.
 */
import { describe, expect, it } from "vitest";

import { describePromptContext } from "@beaver/agent-llm/runRequestToMessages";

const abc = {
    collection_key: "K6L9VDYX",
    name: "abc",
    library_id: 1,
    library_ref: "u",
    item_count: 3,
};

describe("describePromptContext: collections", () => {
    it("names the selected collection and its key", () => {
        const note = describePromptContext({
            content: "can you list the paper in this collection?",
            application_state: {
                current_collection: abc,
                current_collections: [abc],
            },
        });
        expect(note).toContain('"abc"');
        expect(note).toContain("collection_key K6L9VDYX");
        expect(note).toContain('"this collection" refers to');
    });

    it("names a collection set as a chat Source (filters)", () => {
        const note = describePromptContext({
            content: "can you list the paper in this collection?",
            filters: {
                collections: [
                    {
                        library_id: 1,
                        library_ref: "u",
                        zotero_key: "K6L9VDYX",
                        name: "abc",
                    },
                ],
            },
        });
        expect(note).toContain('"abc"');
        expect(note).toContain("collection_key K6L9VDYX");
        expect(note).toContain("Source");
    });

    it("does not name the same collection twice when it is both selected and a Source", () => {
        const note = describePromptContext({
            content: "list this collection",
            application_state: { current_collections: [abc] },
            filters: {
                collections: [
                    {
                        library_id: 1,
                        library_ref: "u",
                        zotero_key: "K6L9VDYX",
                        name: "abc",
                    },
                ],
            },
        });
        // One rendered line per collection (the key appears in the bracket id
        // and again after "collection_key"); a duplicate line would double it.
        expect(note!.match(/K6L9VDYX/g)).toHaveLength(2);
    });

    it("stays silent when no collection is selected or sourced", () => {
        expect(describePromptContext({ content: "hi" })).toBeNull();
        expect(
            describePromptContext({
                content: "hi",
                application_state: {},
                filters: {},
            }),
        ).toBeNull();
    });
});
