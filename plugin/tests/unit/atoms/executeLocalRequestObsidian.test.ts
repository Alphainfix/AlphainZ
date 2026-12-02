/**
 * A question's run with the Obsidian notes, through the real client and a
 * stand-in AlphainO on this computer: their tools are offered and their calls
 * go to AlphainO when it answers; the prompt says so; nothing of it when it
 * is turned off; a tool that writes never reaches AlphainO.
 */
import * as http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The real module: tests/setup.ts keeps a run from asking AlphainO in every other test.
vi.mock('../../../src/services/obsidian', async (importOriginal) => await importOriginal());

const captured: { options?: any; promptContext?: any } = {};

vi.mock('@beaver/agent-llm/localRunner', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@beaver/agent-llm/localRunner')>()),
    runLocalAgent: vi.fn(async (options: any) => {
        captured.options = options;
    }),
}));

vi.mock('../../../src/services/llm/agentConfig', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../src/services/llm/agentConfig')>()),
    refreshSemanticSearchAvailability: vi.fn(async () => {}),
    buildAgentFromPrefs: vi.fn(() => ({
        ok: true,
        provider: {},
        tools: [],
        warnings: [],
        outputTokenLimit: 1000,
        readsImages: false,
    })),
    buildAgentSystemPrompt: vi.fn((context: any) => {
        captured.promptContext = context;
        return 'You are a test.';
    }),
    isSemanticSearchAvailable: vi.fn(() => false),
}));

import { executeLocalRequest } from '../../../react/atoms/executeLocalRun';
import { store } from '../../../react/store';
import { activeRunAtom } from '@beaver/agent-core/run-state/atoms';
import { disposeObsidianTools } from '../../../src/services/obsidian';
import pkg from '../../../package.json';

const get = ((atom: any) => store.get(atom)) as any;
const set = ((atom: any, ...args: any[]) => (store.set as any)(atom, ...args)) as any;

const PREFIX = pkg.config.prefsPrefix;
let prefs: Record<string, unknown> = {};

/** The stand-in AlphainO: one tool that reads, one that writes. */
const calls: Array<{ method: string; name?: string }> = [];
let server: http.Server;
let port = 0;

beforeAll(async () => {
    server = http.createServer((request, response) => {
        let raw = '';
        request.on('data', (chunk) => (raw += chunk));
        request.on('end', () => {
            const message = JSON.parse(raw);
            calls.push({ method: message.method, name: message.params?.name });
            const result = message.method === 'tools/list'
                ? {
                    tools: [
                        { name: 'read_note', description: 'Read a note.', inputSchema: { type: 'object', properties: { note_id: { type: 'string' } }, required: ['note_id'] }, annotations: { readOnlyHint: true } },
                        { name: 'search_vault_fulltext', description: 'Find notes by words.', annotations: { readOnlyHint: true } },
                        { name: 'add_comment', description: 'Comment.', annotations: { readOnlyHint: false } },
                    ],
                }
                : { content: [{ type: 'text', text: JSON.stringify({ note_id: message.params?.arguments?.note_id, text: 'Fern spores travel on the wind.' }) }], isError: false };
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as { port: number }).port;
});

afterAll(async () => {
    disposeObsidianTools();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
    const spare = http.createServer();
    await new Promise<void>((resolve) => spare.listen(0, '127.0.0.1', () => resolve()));
    const free = (spare.address() as { port: number }).port;
    await new Promise<void>((resolve) => spare.close(() => resolve()));
    return free;
}

async function run() {
    captured.options = undefined;
    captured.promptContext = undefined;
    const run = {
        id: 'run-o',
        thread_id: 'thread-o',
        status: 'in_progress',
        user_prompt: { content: 'What did I write about ferns?' },
        model_messages: [],
        created_at: '2026-11-27T06:00:00.000Z',
    } as any;
    store.set(activeRunAtom, run);
    await executeLocalRequest(run, { user_prompt: run.user_prompt, thread_id: 'thread-o' } as any, get, set);
    expect(captured.options).toBeDefined();
    return captured.options as { tools: Array<{ name: string }>; dispatch: (name: string, args: any, context: any) => Promise<any> };
}

const obsidianNames = (options: { tools: Array<{ name: string }> }) => options.tools.map((tool) => tool.name).filter((name) => name.startsWith('obsidian_'));

beforeEach(() => {
    disposeObsidianTools();
    calls.length = 0;
    prefs = { [`${PREFIX}.obsidianVaultPort`]: port };
    (Zotero.Prefs.get as any).mockImplementation((key: string) => prefs[key]);
    store.set(activeRunAtom, null);
});

describe('a run with the Obsidian notes', () => {
    it('offers their tools and sends their calls to AlphainO', async () => {
        const options = await run();

        expect(obsidianNames(options)).toEqual(['obsidian_read_note', 'obsidian_search_vault_fulltext']);
        expect(captured.promptContext).toEqual({ obsidianVault: 'available' });
        // A list of hits from the notes is kept as short as one from the library.
        expect((options as any).toolResultBudgets).toMatchObject({ obsidian_search_vault_fulltext: 12_000, obsidian_get_comments: 20_000 });
        expect((options as any).toolResultBudgets).not.toHaveProperty('obsidian_read_note');
        expect(await options.dispatch('obsidian_read_note', { note_id: 'Ferns' }, { toolCallId: 'c1' })).toEqual({
            note_id: 'Ferns',
            text: 'Fern spores travel on the wind.',
        });
        expect(calls).toContainEqual({ method: 'tools/call', name: 'read_note' });
    });

    it('never sends a tool that writes, though the model asks for it', async () => {
        const options = await run();

        // A failed call, so the chat shows the step as failed and the model reads why.
        await expect(options.dispatch('obsidian_add_comment', { note_id: 'Ferns', text: 'x' }, { toolCallId: 'c2' })).rejects.toThrow(
            'The tool "obsidian_add_comment" is not available here: AlphainZ only reads the Obsidian vault.',
        );
        expect(calls.filter((call) => call.method === 'tools/call')).toEqual([]);
    });

    it('caps the searches of the notes per question, at the library search limit', async () => {
        prefs[`${PREFIX}.maxLibrarySearches`] = 2;
        const options = await run();

        for (let i = 0; i < 2; i += 1) {
            expect(await options.dispatch('obsidian_search_vault_fulltext', { query: `ferns ${i}` }, { toolCallId: `s${i}` })).not.toHaveProperty('refused');
        }
        const refused = await options.dispatch('obsidian_search_vault_fulltext', { query: 'ferns again' }, { toolCallId: 's2' });

        expect(refused).toMatchObject({ refused: true, note: expect.stringContaining("Searches of the user's Obsidian notes are capped at 2 per question") });
        expect(calls.filter((call) => call.method === 'tools/call')).toHaveLength(2);
        // Reading a note is not a search.
        await options.dispatch('obsidian_read_note', { note_id: 'Ferns' }, { toolCallId: 'r1' });
        expect(calls.filter((call) => call.method === 'tools/call')).toHaveLength(3);
    });

    it('leaves the library’s own tools to the library', async () => {
        const options = await run();

        await options.dispatch('return_suggestions', { suggestions: [] }, { toolCallId: 'c3' });

        expect(calls.filter((call) => call.method === 'tools/call')).toEqual([]);
    });

    it('says the notes are out of reach when AlphainO answered here before but not now', async () => {
        prefs[`${PREFIX}.obsidianVaultPort`] = await closedPort();
        prefs[`${PREFIX}.obsidianVaultSeen`] = true;

        const options = await run();

        expect(obsidianNames(options)).toEqual([]);
        expect(captured.promptContext).toEqual({ obsidianVault: 'unavailable' });
    });

    it('does not mention Obsidian to someone who has never used AlphainO', async () => {
        prefs[`${PREFIX}.obsidianVaultPort`] = await closedPort();

        await run();

        expect(captured.promptContext).toEqual({ obsidianVault: 'off' });
    });

    it('has nothing of it while turned off, even after AlphainO has answered here', async () => {
        prefs[`${PREFIX}.obsidianVaultEnabled`] = false;
        prefs[`${PREFIX}.obsidianVaultSeen`] = true;

        const options = await run();

        expect(obsidianNames(options)).toEqual([]);
        expect(captured.promptContext).toEqual({ obsidianVault: 'off' });
        expect(calls).toEqual([]);
        // Answered here, with the reason, not by the library's tools.
        await expect(options.dispatch('obsidian_read_note', {}, { toolCallId: 'c4' })).rejects.toThrow(/turned off in AlphainZ's Settings/);
        expect(calls).toEqual([]);
    });
});
