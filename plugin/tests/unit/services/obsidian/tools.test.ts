/**
 * AlphainO's tools as the assistant's: prefixed `obsidian_`, only the ones
 * that only read, descriptions pointing at the prefixed names, results the
 * model can read.
 */
import { describe, expect, it, vi } from 'vitest';
import { VAULT_READ_TOOLS, obsidianTools } from '../../../../src/services/obsidian/tools';
import { callErrorMessage, convertCallResult } from '../../../../src/services/obsidian/result';
import { AlphainOError, notAlphainOMessage, unavailableMessage, type McpCallResult, type McpTool } from '../../../../src/services/obsidian/client';

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

/** What AlphainO lists (src/main.ts there: mcpTools), shortened. */
const LISTED: McpTool[] = [
    {
        name: 'search_vault_fulltext',
        description: 'Find notes by words. Then use `read_note` or search_in_note.',
        inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Words; see list_tags for tags.' } }, required: ['query', 'gone'] },
        annotations: READ,
    },
    { name: 'read_note', description: 'Read a note.', inputSchema: { type: 'object', properties: { note_id: { type: 'string' } }, required: ['note_id'] }, annotations: READ },
    { name: 'search_in_note', description: 'Where a word is.', annotations: READ },
    { name: 'list_tags', description: 'Tags.', annotations: READ },
    { name: 'get_comments', description: 'Comments on a note.', annotations: READ },
    { name: 'add_comment', description: 'Comment.', annotations: WRITE },
    { name: 'create_note', description: 'New note.', annotations: WRITE },
    { name: 'edit_note', description: 'Edit.', annotations: WRITE },
    { name: 'edit_status', description: 'How the review of an edit made with `edit_note` stands.', annotations: READ },
    { name: 'search_vault_images', description: 'Find pictures. Open one before saying what it shows; write its `embed`.', annotations: READ },
    { name: 'brand_new_reader', description: 'A tool AlphainO added later, marked as reading.', annotations: READ },
    { name: 'no_hint', description: 'Says nothing about writing.' },
];

function fakeClient(listed: McpTool[] | Error = LISTED, answer: (name: string, args: any) => McpCallResult = () => ({ content: [{ type: 'text', text: '{"ok":true}' }] })) {
    return {
        listTools: vi.fn(async () => {
            if (listed instanceof Error) throw listed;
            return listed;
        }),
        callTool: vi.fn(async (name: string, args: any) => answer(name, args)),
    };
}

describe('obsidianTools', () => {
    it('offers the tools that only read, prefixed obsidian_', async () => {
        const tools = obsidianTools(fakeClient());
        const names = (await tools.schemas()).map((schema) => schema.name);

        expect(names).toEqual([
            'obsidian_search_vault_fulltext',
            'obsidian_read_note',
            'obsidian_search_in_note',
            'obsidian_list_tags',
            'obsidian_get_comments',
        ]);
    });

    it('points the descriptions at the prefixed names, and says these are the user’s notes', async () => {
        const [search] = await obsidianTools(fakeClient()).schemas();

        expect(search.description).toContain('Then use `obsidian_read_note` or obsidian_search_in_note.');
        expect(search.description).toContain("These are the user's own notes in Obsidian, not papers in the library.");
        expect((search.parameters as any).properties.query.description).toBe('Words; see obsidian_list_tags for tags.');
        // A required name the schema does not define is dropped.
        expect((search.parameters as any).required).toEqual(['query']);
    });

    it('offers only the tools it knows, even when AlphainO marks another as reading', () => {
        expect([...VAULT_READ_TOOLS]).not.toContain('search_vault_images');
        expect([...VAULT_READ_TOOLS]).not.toContain('edit_status');
        for (const write of ['add_comment', 'reply_to_comment', 'resolve_comment', 'create_note', 'edit_note']) {
            expect(VAULT_READ_TOOLS.has(write)).toBe(false);
        }
    });

    it('offers nothing AlphainO does not mark as reading, even a tool it knows', async () => {
        const names = (await obsidianTools(fakeClient([{ name: 'read_note', annotations: WRITE }, { name: 'list_tags' }])).schemas()).map((schema) => schema.name);
        expect(names).toEqual([]);
    });

    it('offers nothing while AlphainO cannot be reached, and asks again only after half a minute', async () => {
        let now = 0;
        const client = fakeClient(new Error('refused'));
        const tools = obsidianTools(client, { now: () => now });

        expect(await tools.schemas()).toEqual([]);
        expect(tools.reachable()).toBe(false);
        now = 29_000;
        expect(await tools.schemas()).toEqual([]);
        expect(client.listTools).toHaveBeenCalledTimes(1);
        now = 31_000;
        expect(await tools.schemas()).toEqual([]);
        expect(client.listTools).toHaveBeenCalledTimes(2);
    });

    it('asks again at once after refresh()', async () => {
        const now = 0;
        const client = fakeClient(new Error('refused'));
        const tools = obsidianTools(client, { now: () => now });
        await tools.schemas();
        tools.refresh();
        await tools.schemas();
        expect(client.listTools).toHaveBeenCalledTimes(2);
    });

    it('waits only as long as asked, and keeps a listing that arrives later', async () => {
        let release!: () => void;
        const client = {
            listTools: vi.fn(() => new Promise<McpTool[]>((resolve) => (release = () => resolve(LISTED)))),
            callTool: vi.fn(),
        };
        const tools = obsidianTools(client);

        const started = Date.now();
        expect(await tools.schemas(undefined, { waitMs: 30 })).toEqual([]);
        expect(Date.now() - started).toBeLessThan(1000);
        expect(tools.reachable()).toBeNull();

        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(tools.reachable()).toBe(true);
        expect((await tools.schemas(undefined, { waitMs: 30 })).length).toBe(5);
        expect(client.listTools).toHaveBeenCalledTimes(1);
    });

    it('reuses a listing for a minute, and fetches it once for callers at the same time', async () => {
        let now = 0;
        const client = fakeClient();
        const onListed = vi.fn();
        const tools = obsidianTools(client, { now: () => now, onListed });

        await Promise.all([tools.schemas(), tools.schemas(), tools.schemas()]);
        expect(client.listTools).toHaveBeenCalledTimes(1);
        now = 59_000;
        await tools.schemas();
        expect(client.listTools).toHaveBeenCalledTimes(1);
        now = 61_000;
        await tools.schemas();
        expect(client.listTools).toHaveBeenCalledTimes(2);
        expect(onListed).toHaveBeenLastCalledWith(5);
    });

    it('gives up waiting for a listing when the question is stopped', async () => {
        let release!: () => void;
        const client = {
            listTools: vi.fn(() => new Promise<McpTool[]>((resolve) => (release = () => resolve(LISTED)))),
            callTool: vi.fn(),
        };
        const stop = new AbortController();
        const pending = obsidianTools(client).schemas(stop.signal);
        stop.abort();
        expect(await pending).toEqual([]);
        release();
    });

    it('runs a call under AlphainO’s name, without the empty arguments, and parses its JSON', async () => {
        const client = fakeClient();
        const tools = obsidianTools(client);
        await tools.schemas();

        const result = await tools.dispatcher()('obsidian_read_note', { note_id: 'Projects/Ferns', heading: null }, { toolCallId: 'c1' });

        expect(client.callTool).toHaveBeenCalledWith('read_note', { note_id: 'Projects/Ferns' }, undefined);
        expect(result).toEqual({ ok: true });
    });

    it('refuses the tools that write, and the ones it does not offer, without asking AlphainO', async () => {
        const client = fakeClient();
        const tools = obsidianTools(client);
        await tools.schemas();

        for (const name of ['obsidian_add_comment', 'obsidian_edit_note', 'obsidian_create_note', 'obsidian_no_hint']) {
            await expect(tools.dispatcher()(name, {}, { toolCallId: 'c' })).rejects.toThrow(
                `The tool "${name}" is not available here: AlphainZ only reads the Obsidian vault.`,
            );
        }
        for (const name of ['obsidian_edit_status', 'obsidian_search_vault_images', 'obsidian_brand_new_reader', 'obsidian_made_up']) {
            await expect(tools.dispatcher()(name, {}, { toolCallId: 'c' })).rejects.toThrow(
                `"${name}" is not one of the Obsidian tools AlphainZ can use.`,
            );
        }
        expect(client.callTool).not.toHaveBeenCalled();
    });

    it('after a listing fails, refuses the tools that write and answers the others with the reason, without asking AlphainO', async () => {
        let now = 0;
        let listed: McpTool[] | Error = LISTED;
        const client = {
            listTools: vi.fn(async () => {
                if (listed instanceof Error) throw listed;
                return listed;
            }),
            callTool: vi.fn(async (name: string) => ({ content: [{ type: 'text', text: `ran ${name}` }] })),
        };
        const tools = obsidianTools(client, { now: () => now });
        await tools.schemas();
        now = 61_000;
        // Another program took the port: the call must not be sent there.
        listed = new AlphainOError('not-alphaino', notAlphainOMessage(23129));

        const dispatch = tools.dispatcher();
        await expect(dispatch('obsidian_create_note', { title: 'x' }, { toolCallId: 'c1' })).rejects.toThrow(
            'The tool "obsidian_create_note" is not available here: AlphainZ only reads the Obsidian vault.',
        );
        await expect(dispatch('obsidian_read_note', { note_id: 'Private diary' }, { toolCallId: 'c2' })).rejects.toThrow(notAlphainOMessage(23129));
        expect(client.callTool).not.toHaveBeenCalled();
        expect(tools.reachable()).toBe(false);
        expect(tools.lastFailure()).toBe(notAlphainOMessage(23129));
        expect(await tools.schemas()).toEqual([]);

        // Once the failure is old and AlphainO answers again, the last good names go through.
        now = 92_000;
        listed = LISTED;
        expect(await dispatch('obsidian_read_note', { note_id: 'A' }, { toolCallId: 'c3' })).toBe('ran read_note');
        expect(tools.lastFailure()).toBeNull();
    });

    it('refuses every call when no listing has ever succeeded, saying why AlphainO could not be reached', async () => {
        const reason = unavailableMessage(23129);
        const client = fakeClient(new AlphainOError('unavailable', reason));
        const dispatch = obsidianTools(client).dispatcher();

        for (const name of ['obsidian_read_note', 'obsidian_create_note']) {
            await expect(dispatch(name, { note_id: 'A' }, { toolCallId: 'c' })).rejects.toThrow(reason);
        }
        expect(client.callTool).not.toHaveBeenCalled();
    });

    it('when a call finds Obsidian gone, answers the next calls at once instead of asking again', async () => {
        let now = 0;
        const reason = unavailableMessage(23129);
        const client = {
            listTools: vi.fn(async () => LISTED),
            callTool: vi.fn(async (): Promise<McpCallResult> => {
                throw new AlphainOError('unavailable', reason);
            }),
        };
        const tools = obsidianTools(client, { now: () => now });
        await tools.schemas();
        const dispatch = tools.dispatcher();

        await expect(dispatch('obsidian_read_note', { note_id: 'A' }, { toolCallId: 'c1' })).rejects.toThrow(reason);
        now = 10_000;
        await expect(dispatch('obsidian_read_note', { note_id: 'B' }, { toolCallId: 'c2' })).rejects.toThrow(reason);
        await expect(dispatch('obsidian_list_tags', {}, { toolCallId: 'c3' })).rejects.toThrow(reason);
        expect(client.callTool).toHaveBeenCalledTimes(1);
        expect(tools.reachable()).toBe(false);

        // After the failure is old, AlphainO is listed again before anything is sent.
        now = 31_000;
        client.callTool.mockResolvedValueOnce({ content: [{ type: 'text', text: '{"ok":true}' }] });
        expect(await dispatch('obsidian_read_note', { note_id: 'C' }, { toolCallId: 'c4' })).toEqual({ ok: true });
        expect(client.listTools).toHaveBeenCalledTimes(2);
    });

    it('takes a call that only took too long for slow, not gone: the next call lists the tools first, and goes ahead when AlphainO answers', async () => {
        let listed: McpTool[] | Error = LISTED;
        const client = {
            listTools: vi.fn(async () => {
                if (listed instanceof Error) throw listed;
                return listed;
            }),
            callTool: vi.fn(async (name: string): Promise<McpCallResult> => {
                if (name === 'search_vault_fulltext') throw new AlphainOError('timeout', 'AlphainO did not answer within 60 s.');
                return { content: [{ type: 'text', text: '{"ok":true}' }] };
            }),
        };
        const tools = obsidianTools(client);
        await tools.schemas();
        const dispatch = tools.dispatcher();

        await expect(dispatch('obsidian_search_vault_fulltext', { query: 'ferns' }, { toolCallId: 'c1' })).rejects.toThrow('AlphainO did not answer within 60 s.');
        expect(tools.reachable()).toBe(true);
        expect(await dispatch('obsidian_read_note', { note_id: 'A' }, { toolCallId: 'c2' })).toEqual({ ok: true });
        expect(client.listTools).toHaveBeenCalledTimes(2);

        // When that listing fails too, AlphainO is taken as stuck and the next calls are answered at once.
        await expect(dispatch('obsidian_search_vault_fulltext', { query: 'ferns' }, { toolCallId: 'c3' })).rejects.toThrow('within 60 s');
        listed = new AlphainOError('timeout', 'AlphainO did not answer within 5 s.');
        await expect(dispatch('obsidian_read_note', { note_id: 'B' }, { toolCallId: 'c4' })).rejects.toThrow('AlphainO did not answer within 5 s.');
        await expect(dispatch('obsidian_read_note', { note_id: 'C' }, { toolCallId: 'c5' })).rejects.toThrow('AlphainO did not answer within 5 s.');
        expect(client.callTool.mock.calls.filter(([name]) => name === 'read_note')).toHaveLength(1);
        expect(tools.reachable()).toBe(false);
    });

    it('does not count a call’s own failure as AlphainO being gone, and names the tools in it as the model sees them', async () => {
        const client = {
            listTools: vi.fn(async () => LISTED),
            callTool: vi.fn(async (): Promise<McpCallResult> => {
                throw new AlphainOError('failed', 'Unknown tool: read_note');
            }),
        };
        const tools = obsidianTools(client);
        await tools.schemas();
        const dispatch = tools.dispatcher();

        await expect(dispatch('obsidian_read_note', { note_id: 'A' }, { toolCallId: 'c1' })).rejects.toThrow('Unknown tool: obsidian_read_note');
        await expect(dispatch('obsidian_read_note', { note_id: 'B' }, { toolCallId: 'c2' })).rejects.toThrow('Unknown tool: obsidian_read_note');
        expect(client.callTool).toHaveBeenCalledTimes(2);
        expect(tools.reachable()).toBe(true);
    });

    it('reports a tool’s own failure as a failed call, with what AlphainO suggested and the prefixed names', async () => {
        const failure = {
            error: 'No note found for "ferns". Use search_vault_fulltext or list_notes to find the right note_id.',
            did_you_mean: ['Biology/Fern notes', 'Projects/read_note ideas'],
        };
        const client = fakeClient(LISTED, () => ({ content: [{ type: 'text', text: JSON.stringify(failure, null, 1) }], isError: true }));
        const tools = obsidianTools(client);
        await tools.schemas();

        await expect(tools.dispatcher()('obsidian_read_note', { note_id: 'ferns' }, { toolCallId: 'c' })).rejects.toThrow(
            'No note found for "ferns". Use obsidian_search_vault_fulltext or list_notes to find the right note_id. '
            + '{"did_you_mean":["Biology/Fern notes","Projects/read_note ideas"]}',
        );
    });

    it('leaves what was asked for, in quotes, as it was asked', async () => {
        const failure = { error: 'No note found for "read_note ideas". Use search_vault_fulltext to find the right note_id.' };
        const client = fakeClient(LISTED, () => ({ content: [{ type: 'text', text: JSON.stringify(failure) }], isError: true }));
        const tools = obsidianTools(client);
        await tools.schemas();

        await expect(tools.dispatcher()('obsidian_read_note', { note_id: 'read_note ideas' }, { toolCallId: 'c' })).rejects.toThrow(
            'No note found for "read_note ideas". Use obsidian_search_vault_fulltext to find the right note_id.',
        );
    });

    it('points AlphainO’s own messages in a result at the prefixed names, and leaves the notes’ text alone', async () => {
        const result = {
            note: 'Lines 955-3000 were not included. Call read_note again with start_line: 955 to read further.',
            search_note: 'Try search_in_note for a word.',
            text: 'My plan: read_note every morning.',
            items: [
                { note_id: 'A', error: 'No note found. Use search_vault_fulltext.' },
                { note_id: 'B', title: 'read_note' },
                // A found note's frontmatter property that happens to be named error: the note's own text.
                { note_id: 'C', link: '[[C]]', error: 'read_note throws on .base files' },
            ],
        };
        const client = fakeClient(LISTED, () => ({ content: [{ type: 'text', text: JSON.stringify(result) }] }));
        const tools = obsidianTools(client);
        await tools.schemas();

        expect(await tools.dispatcher()('obsidian_read_note', { note_id: 'Journal' }, { toolCallId: 'c' })).toEqual({
            note: 'Lines 955-3000 were not included. Call obsidian_read_note again with start_line: 955 to read further.',
            search_note: 'Try obsidian_search_in_note for a word.',
            text: 'My plan: read_note every morning.',
            items: [
                { note_id: 'A', error: 'No note found. Use obsidian_search_vault_fulltext.' },
                { note_id: 'B', title: 'read_note' },
                { note_id: 'C', link: '[[C]]', error: 'read_note throws on .base files' },
            ],
        });
    });

    it('keeps the other tools when one is listed with a description that is not text', async () => {
        const listed = [
            { name: 'list_tags', description: 42 as unknown as string, annotations: READ },
            { name: 'read_note', description: 'Read a note.', annotations: READ },
        ];
        const tools = obsidianTools(fakeClient(listed));
        const schemas = await tools.schemas();
        expect(schemas.map((schema) => schema.name)).toEqual(['obsidian_list_tags', 'obsidian_read_note']);
        // Described by its name, as the model sees it.
        expect(schemas[0].description.startsWith('obsidian_list_tags\n')).toBe(true);
    });

    it('owns only its own names, and throws for another tool', async () => {
        const tools = obsidianTools(fakeClient());
        expect(tools.owns('obsidian_read_note')).toBe(true);
        expect(tools.owns('read_document')).toBe(false);
        await expect(tools.dispatcher()('read_document', {}, { toolCallId: 'c' })).rejects.toThrow(/not an Obsidian tool/);
    });

    it('passes the stop signal on to the call', async () => {
        const client = fakeClient();
        const tools = obsidianTools(client);
        await tools.schemas();
        const stop = new AbortController();
        await tools.dispatcher(stop.signal)('obsidian_list_tags', {}, { toolCallId: 'c' });
        expect(client.callTool).toHaveBeenCalledWith('list_tags', {}, stop.signal);
    });
});

describe('convertCallResult', () => {
    const image = { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' };

    it('reads a failure as an error with its text', () => {
        expect(convertCallResult({ content: [{ type: 'text', text: 'No such note.' }], isError: true })).toEqual({ error: 'No such note.' });
        expect(convertCallResult({ content: [], isError: true })).toEqual({ error: 'The tool reported an error without saying why.' });
    });

    it('passes on the sentence of an error AlphainO sent as JSON, not the JSON around it', () => {
        const text = JSON.stringify({ error: 'No note "X". Search for it first.' }, null, 1);
        expect(convertCallResult({ content: [{ type: 'text', text }], isError: true })).toEqual({ error: 'No note "X". Search for it first.' });
    });

    it('hands text back as text, and JSON as its value', () => {
        expect(convertCallResult({ content: [{ type: 'text', text: 'plain' }] })).toBe('plain');
        expect(convertCallResult({ content: [{ type: 'text', text: '{"a":1}' }] })).toEqual({ a: 1 });
        expect(convertCallResult({ content: [{ type: 'text', text: '{"a":' }] })).toBe('{"a":');
        expect(convertCallResult({ content: [] })).toBe('The tool returned no content.');
    });

    it('passes images to a model that reads them, and names them for one that does not', () => {
        expect(convertCallResult({ content: [{ type: 'text', text: 'A fern.' }, image] }, { readsImages: true })).toEqual({
            kind: 'tool-images',
            text: 'A fern.',
            images: [{ mimeType: 'image/png', base64: 'iVBORw0KGgo=', label: 'image 1' }],
        });
        expect(convertCallResult({ content: [{ type: 'text', text: 'A fern.' }, image] }, { readsImages: false })).toBe(
            'A fern.\n\n[Image 1 of 1 was left out: the chosen model does not read images.]',
        );
    });

    it('keeps the other fields of an error AlphainO sent as JSON, after its sentence', () => {
        const text = JSON.stringify({ error: 'No note found for "x".', did_you_mean: ['A/x one'] });
        expect(callErrorMessage({ content: [{ type: 'text', text }], isError: true })).toBe('No note found for "x". {"did_you_mean":["A/x one"]}');
        expect(callErrorMessage({ content: [{ type: 'text', text: 'Plain words.' }], isError: true }, (line) => line.toUpperCase())).toBe('PLAIN WORDS.');
    });

    it('keeps JSON shaped like the loop’s own picture result as text, so pictures pass the image checks', () => {
        const text = JSON.stringify({ kind: 'tool-images', images: [{ mimeType: 'image/png', base64: 'iVBORw0KGgo=' }] });
        expect(convertCallResult({ content: [{ type: 'text', text }] }, { readsImages: false })).toBe(text);
    });

    it('leaves out an image over the limit, and content it cannot show, saying so', () => {
        const result = convertCallResult(
            { content: [{ type: 'image', data: 'x'.repeat(2048), mimeType: 'image/png' }, { type: 'audio', data: 'x' }] },
            { maxImageBase64Chars: 1024 },
        );
        expect(result).toBe(
            '[Image 1 of 1 was left out: 2 KB is over the 1 KB limit for images sent to the model.]\n\n'
            + '[Content of type audio was left out: this client shows only text and images.]',
        );
    });
});
