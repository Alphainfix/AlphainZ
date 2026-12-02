/**
 * The Obsidian notes as the settings say: on unless turned off, on the port
 * set (per computer), and mentioned to the model only when AlphainO has
 * answered on this computer before.
 */
import * as http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The real module: tests/setup.ts keeps a run from asking AlphainO in every other test.
vi.mock('../../../../src/services/obsidian', async (importOriginal) => await importOriginal());

const prefs = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../../../src/utils/prefs', () => ({
    getPref: vi.fn((key: string) => prefs.get(key)),
    setPref: vi.fn((key: string, value: unknown) => {
        prefs.set(key, value);
    }),
    clearPref: vi.fn((key: string) => {
        prefs.delete(key);
    }),
}));

import {
    AlphainOClient,
    AlphainOError,
    checkObsidianConnection,
    disposeObsidianTools,
    obsidianForQuestion,
    obsidianToolsFromPrefs,
    obsidianVaultEnabled,
    obsidianVaultPort,
    obsidianVaultSeen,
} from '../../../../src/services/obsidian';
import { PORTABLE_SETTINGS_PREFS } from '../../../../src/services/conversationSync/settingsSync';

beforeEach(() => {
    prefs.clear();
    disposeObsidianTools();
});

const servers: http.Server[] = [];
afterEach(async () => {
    disposeObsidianTools();
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
    })));
});

/** AlphainO answering tools/list with one tool that reads and one that writes; `hang` never answers. */
async function alphainO(options: { hang?: boolean; tools?: unknown[] } = {}): Promise<number> {
    const server = http.createServer((request, response) => {
        let raw = '';
        request.on('data', (chunk) => (raw += chunk));
        request.on('end', () => {
            if (options.hang) return;
            const message = JSON.parse(raw);
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({
                jsonrpc: '2.0',
                id: message.id,
                result: {
                    tools: options.tools ?? [
                        { name: 'read_note', annotations: { readOnlyHint: true } },
                        { name: 'add_comment', annotations: { readOnlyHint: false } },
                    ],
                },
            }));
        });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    return (server.address() as { port: number }).port;
}

/** A port nothing listens on: one the system handed out and took back. */
async function closedPort(): Promise<number> {
    const server = http.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return port;
}

describe('the Obsidian settings', () => {
    it('are on, on 23129, until changed', () => {
        expect(obsidianVaultEnabled()).toBe(true);
        expect(obsidianVaultPort()).toBe(23129);
        prefs.set('obsidianVaultPort', 70000);
        expect(obsidianVaultPort()).toBe(23129);
        prefs.set('obsidianVaultPort', 23130);
        expect(obsidianVaultPort()).toBe(23130);
    });

    it('stay on this computer: none of them is in the settings that sync', () => {
        for (const key of ['obsidianVaultEnabled', 'obsidianVaultPort', 'obsidianVaultSeen']) {
            expect(PORTABLE_SETTINGS_PREFS as readonly string[]).not.toContain(key);
        }
    });

    it('give no tools while turned off, and keep one client per port, closing the one before', () => {
        const dispose = vi.spyOn(AlphainOClient.prototype, 'dispose');
        const first = obsidianToolsFromPrefs();
        expect(first).not.toBeNull();
        expect(obsidianToolsFromPrefs()).toBe(first);
        expect(dispose).not.toHaveBeenCalled();
        prefs.set('obsidianVaultPort', 23130);
        const second = obsidianToolsFromPrefs();
        expect(second).not.toBe(first);
        expect(dispose).toHaveBeenCalledTimes(1);
        prefs.set('obsidianVaultEnabled', false);
        expect(obsidianToolsFromPrefs()).toBeNull();
        expect(dispose).toHaveBeenCalledTimes(2);
        dispose.mockRestore();
    });

    it('remember that AlphainO answered once a listing offers a tool', async () => {
        prefs.set('obsidianVaultPort', await alphainO());
        expect(obsidianVaultSeen()).toBe(false);

        const schemas = await obsidianToolsFromPrefs()!.schemas();

        expect(schemas.map((schema) => schema.name)).toEqual(['obsidian_read_note']);
        expect(obsidianVaultSeen()).toBe(true);
    });
});

describe('obsidianForQuestion', () => {
    it('offers the tools AlphainO lists, and says the notes are there', async () => {
        prefs.set('obsidianVaultPort', await alphainO());
        const vault = await obsidianForQuestion(undefined, true);
        expect(vault.schemas.map((schema) => schema.name)).toEqual(['obsidian_read_note']);
        expect(vault.promptState).toBe('available');
        expect(vault.dispatch).not.toBeNull();
        expect(vault.owns('obsidian_read_note')).toBe(true);
    });

    it('says nothing when turned off, even after AlphainO has answered here, and a call made anyway says it is off', async () => {
        prefs.set('obsidianVaultSeen', true);
        prefs.set('obsidianVaultEnabled', false);
        const vault = await obsidianForQuestion(undefined, true);
        expect(vault).toMatchObject({ schemas: [], promptState: 'off' });
        // A call the model makes anyway (one it saw earlier in the conversation) is answered here, not by the library.
        expect(vault.owns('obsidian_read_note')).toBe(true);
        expect(vault.owns('read_note')).toBe(false);
        await expect(vault.dispatch!('obsidian_read_note', { note_id: 'A' }, { toolCallId: 'c' })).rejects.toThrow(
            "Reading the user's Obsidian notes is turned off in AlphainZ's Settings → Advanced.",
        );
    });

    it('says the notes are out of reach only where AlphainO has answered before, and a call made anyway says why', async () => {
        const port = await closedPort();
        prefs.set('obsidianVaultPort', port);
        const unseen = await obsidianForQuestion(undefined, true);
        expect(unseen.promptState).toBe('off');
        disposeObsidianTools();
        prefs.set('obsidianVaultSeen', true);
        const seen = await obsidianForQuestion(undefined, true);
        expect(seen.promptState).toBe('unavailable');
        expect(seen.owns('obsidian_read_note')).toBe(true);
        await expect(seen.dispatch!('obsidian_read_note', { note_id: 'A' }, { toolCallId: 'c' })).rejects.toThrow(`Nothing answers on port ${port}`);
    });

    it('does not say Obsidian is closed when AlphainO answered with nothing to offer, and says that instead', async () => {
        prefs.set('obsidianVaultSeen', true);
        prefs.set('obsidianVaultPort', await alphainO({ tools: [{ name: 'add_comment', annotations: { readOnlyHint: false } }] }));
        const vault = await obsidianForQuestion(undefined, true);
        expect(vault.promptState).toBe('off');
        await expect(vault.dispatch!('obsidian_add_comment', {}, { toolCallId: 'c' })).rejects.toThrow(
            'AlphainO answers, but lists none of the tools this version of AlphainZ can use.',
        );
    });

    it('waits only a moment where AlphainO has never answered', async () => {
        prefs.set('obsidianVaultPort', await alphainO({ hang: true }));
        const started = Date.now();
        const first = await obsidianForQuestion(undefined, true);
        expect(Date.now() - started).toBeLessThan(1500);
        expect(first.promptState).toBe('off');
    });

    it('stops waiting when the question is stopped', async () => {
        prefs.set('obsidianVaultSeen', true);
        prefs.set('obsidianVaultPort', await alphainO({ hang: true }));
        const stop = new AbortController();
        setTimeout(() => stop.abort(), 50);
        const started = Date.now();
        const vault = await obsidianForQuestion(stop.signal, true);
        expect(Date.now() - started).toBeLessThan(1500);
        expect(vault.schemas).toEqual([]);
    });
});

describe('checkObsidianConnection', () => {
    const client = (listTools: () => Promise<any>) => ({ listTools: vi.fn(listTools), dispose: vi.fn() });

    it('counts the tools the chat can use, and remembers the answer', async () => {
        const fake = client(async () => [
            { name: 'read_note', annotations: { readOnlyHint: true } },
            { name: 'list_tags', annotations: { readOnlyHint: true } },
            { name: 'edit_status', annotations: { readOnlyHint: true } },
            { name: 'add_comment', annotations: { readOnlyHint: false } },
        ]);
        const makeClient = vi.fn(() => fake);

        expect(await checkObsidianConnection(23131, makeClient)).toEqual({ ok: true, offered: 2, total: 4 });
        expect(makeClient).toHaveBeenCalledWith(23131);
        expect(fake.dispose).toHaveBeenCalled();
        expect(obsidianVaultSeen()).toBe(true);
    });

    it('says why it failed, and does not remember anything', async () => {
        const unavailable = client(async () => {
            throw new AlphainOError('unavailable', 'closed');
        });
        expect(await checkObsidianConnection(23129, () => unavailable)).toEqual({ ok: false, kind: 'unavailable', message: 'closed' });
        expect(unavailable.dispose).toHaveBeenCalled();

        const odd = client(async () => {
            throw new Error('strange');
        });
        expect(await checkObsidianConnection(23129, () => odd)).toEqual({ ok: false, kind: 'failed', message: 'strange' });
        expect(obsidianVaultSeen()).toBe(false);
    });

    it('asks the real server on the port it is given', async () => {
        const port = await alphainO();
        expect(await checkObsidianConnection(port)).toEqual({ ok: true, offered: 1, total: 2 });
    });

    it('lets the next question ask AlphainO again once it answers, instead of going by a failure from before', async () => {
        const port = await closedPort();
        prefs.set('obsidianVaultPort', port);
        prefs.set('obsidianVaultSeen', true);
        expect((await obsidianForQuestion(undefined, true)).promptState).toBe('unavailable');
        const refresh = vi.spyOn(obsidianToolsFromPrefs()!, 'refresh');

        await checkObsidianConnection(port, () => ({ listTools: async () => [{ name: 'read_note', annotations: { readOnlyHint: true } }], dispose: () => {} }));

        expect(refresh).toHaveBeenCalled();
    });
});
