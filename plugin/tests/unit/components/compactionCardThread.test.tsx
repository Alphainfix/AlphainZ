// @vitest-environment jsdom

/**
 * The summary card belongs to the chat it was opened in.
 *
 * The card stays until it is closed, and the user can open another chat
 * meanwhile. Discard must throw away the summary the card shows, that chat's,
 * and leave the chat now open alone; and the card goes away once another chat
 * is open, so it never shows one chat's summary over another.
 */
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { Provider } from 'jotai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { writeThread } = vi.hoisted(() => ({ writeThread: vi.fn(async () => true) }));

// A sync backend, to see which chat a discard is passed on to the other computers for.
vi.mock('../../../src/services/conversationSync', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../src/services/conversationSync')>()),
    getConversationBackend: () => ({ writeThread }),
}));

import { currentThreadIdAtom } from '@beaver/agent-core/run-state/atoms';
import { store } from '../../../react/store';
import { threadCompactionAtom } from '../../../react/atoms/threadCompaction';
import { popupMessagesAtom } from '../../../react/atoms/ui';
import { CompactionMarker } from '../../../react/components/agentRuns/ContextCompressionIndicator';

const SUMMARY_A = {
    summary: 'Topic: honeybee navigation in meadows.',
    throughRunId: 'run-a12',
    createdAt: '2026-11-27T10:00:00.000Z',
    runCount: 12,
};
const SUMMARY_B = {
    summary: 'Topic: how fern spores travel.',
    throughRunId: 'run-b8',
    createdAt: '2026-11-27T11:00:00.000Z',
    runCount: 8,
};

const setThreadCompaction = vi.fn(async (_userId: string, _threadId: string, _record: unknown) => {});

const roots: Root[] = [];

async function render(element: React.ReactElement): Promise<HTMLDivElement> {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
        root.render(<Provider store={store}>{element}</Provider>);
    });
    return host;
}

const cardIsOpen = () => store.get(popupMessagesAtom).some((popup) => popup.id === 'compaction-summary');

/** Clicks the marker in chat A, as the user does, and returns the card it opened. */
async function openCardInA() {
    const marker = await render(<CompactionMarker />);
    await act(async () => {
        marker.querySelector('button')!.click();
    });
    const card = store.get(popupMessagesAtom).find((popup) => popup.id === 'compaction-summary');
    expect(card).toBeDefined();
    return card!;
}

/**
 * A chat opens as loading a thread does it, in three steps with time between
 * them: the summary on screen is cleared, the thread becomes the open one,
 * and its own summary is loaded once its runs are in.
 */
async function openChat(threadId: string | null, summary: typeof SUMMARY_B | null) {
    await act(async () => {
        store.set(threadCompactionAtom, null);
    });
    await act(async () => {
        store.set(currentThreadIdAtom, threadId);
    });
    await act(async () => {
        store.set(threadCompactionAtom, summary);
    });
}

async function clickDiscard(host: HTMLElement) {
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Discard summary'));
    expect(button).toBeDefined();
    await act(async () => {
        button!.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    setThreadCompaction.mockClear();
    writeThread.mockClear();
    (Zotero as any).AlphainZ = { db: { setThreadCompaction } };
    store.set(popupMessagesAtom, []);
    store.set(currentThreadIdAtom, 'thread-a');
    store.set(threadCompactionAtom, SUMMARY_A);
});

afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
});

describe('the summary card belongs to the chat it was opened in', () => {
    it('discards that chat’s summary even after another chat was opened', async () => {
        const card = await openCardInA();
        await openChat('thread-b', SUMMARY_B);

        // The card's own Discard, as it was handed to the popup.
        await act(async () => {
            await (card.customContent as React.ReactElement<{ onDiscard: () => Promise<void> }>).props.onDiscard();
        });

        expect(setThreadCompaction).toHaveBeenCalledTimes(1);
        expect(setThreadCompaction).toHaveBeenCalledWith(expect.any(String), 'thread-a', null);
        expect(writeThread).toHaveBeenCalledWith(expect.anything(), expect.any(String), 'thread-a', expect.any(String));
        // Chat B keeps its summary, on screen and for its next message.
        expect(store.get(threadCompactionAtom)).toEqual(SUMMARY_B);
        expect(cardIsOpen()).toBe(false);
    });

    it('closes when another chat is opened', async () => {
        const card = await openCardInA();
        await render(card.customContent as React.ReactElement);

        await openChat('thread-b', SUMMARY_B);

        expect(cardIsOpen()).toBe(false);
        expect(setThreadCompaction).not.toHaveBeenCalled();
    });

    it('closes when a new chat is started', async () => {
        const card = await openCardInA();
        await render(card.customContent as React.ReactElement);

        await openChat(null, null);

        expect(cardIsOpen()).toBe(false);
    });

    it('does not offer Discard when it comes on screen with another chat open', async () => {
        const card = await openCardInA();
        await openChat('thread-b', SUMMARY_B);

        const host = await render(card.customContent as React.ReactElement);

        expect(host.textContent).not.toContain('Discard summary');
        expect(cardIsOpen()).toBe(false);
    });

    it('stays open while the same chat is loaded again', async () => {
        const card = await openCardInA();
        const host = await render(card.customContent as React.ReactElement);

        await openChat('thread-a', SUMMARY_A);

        expect(cardIsOpen()).toBe(true);
        expect(host.textContent).toContain('Discard summary');
    });

    it('closes when the same chat gets a newer summary than the one it shows', async () => {
        const card = await openCardInA();
        await render(card.customContent as React.ReactElement);

        await act(async () => {
            store.set(threadCompactionAtom, { ...SUMMARY_A, createdAt: '2026-11-27T12:00:00.000Z', runCount: 20 });
        });

        expect(cardIsOpen()).toBe(false);
        expect(setThreadCompaction).not.toHaveBeenCalled();
    });

    it('stays open, and says so, when the summary could not be discarded', async () => {
        setThreadCompaction.mockRejectedValueOnce(new Error('database is locked'));
        const card = await openCardInA();
        const host = await render(card.customContent as React.ReactElement);

        await clickDiscard(host);

        expect(cardIsOpen()).toBe(true);
        expect(host.textContent).toContain('The summary could not be discarded. Try again.');
        expect(store.get(threadCompactionAtom)).toEqual(SUMMARY_A);
        expect(writeThread).not.toHaveBeenCalled();

        // A second try that works closes it.
        await clickDiscard(host);
        expect(cardIsOpen()).toBe(false);
        expect(store.get(threadCompactionAtom)).toBeNull();
    });

    it('discards the summary of the chat on screen when nothing was switched', async () => {
        const card = await openCardInA();
        const host = await render(card.customContent as React.ReactElement);

        await clickDiscard(host);

        expect(setThreadCompaction).toHaveBeenCalledTimes(1);
        expect(setThreadCompaction).toHaveBeenCalledWith(expect.any(String), 'thread-a', null);
        expect(store.get(threadCompactionAtom)).toBeNull();
        expect(cardIsOpen()).toBe(false);
    });
});
