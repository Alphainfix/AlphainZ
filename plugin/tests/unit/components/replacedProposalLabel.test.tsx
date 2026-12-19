// @vitest-environment jsdom

/**
 * A proposal replaced by a later one for the same passage.
 *
 * It is withdrawn so that only one of the two can be applied, and its record is
 * set to rejected — but the user said no to nothing, so its card does not say
 * "Rejected".
 */
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WITHDRAWN_PROPOSAL_NOTE } from '../../../src/services/llm/actionOutcomes';

vi.mock('../../../src/services/systemNotifications', () => ({
    notifyApprovalRequest: vi.fn(),
    notifyUserQuestion: vi.fn(),
}));

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    (Zotero as any).AlphainZ = { data: { env: 'test' } };
    // The card looks up the attachment it would highlight; here it is not in the library.
    (Zotero as any).Items = {
        ...((Zotero as any).Items ?? {}),
        getByLibraryAndKeyAsync: async () => false,
        getByLibraryAndKey: () => false,
    };
});

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

async function settledLine(errorMessage?: string): Promise<string> {
    const { store } = await import('../../../react/store');
    const { Provider } = await import('jotai');
    const agentActions = await import('../../../react/agents/agentActions');
    const { AgentActionView } = await import('../../../react/host/zotero/components/AgentActionView');
    const { toolExpandedAtom } = await import('../../../react/atoms/messageUIState');
    store.set(toolExpandedAtom as any, {});
    store.set(agentActions.pendingApprovalsAtom, new Map());
    store.set(agentActions.threadAgentActionsAtom, [{
        id: 'highlight-1',
        run_id: 'run-1',
        toolcall_id: 'call-1',
        action_type: 'create_highlight_annotations',
        status: 'rejected',
        ...(errorMessage ? { error_message: errorMessage } : {}),
        proposed_data: {
            resolved_ref: { library_id: 1, zotero_key: 'ATTACH01' },
            items: [{ text: 'The waggle dance tells nestmates how far away the food source lies.', page_locations: [{ page_idx: 0, boxes: [] }] }],
        },
    } as any]);

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
        root!.render(React.createElement(Provider, { store }, React.createElement(AgentActionView, {
            toolcallId: 'call-1',
            toolName: 'create_highlight_annotations',
            runId: 'run-1',
            responseIndex: 0,
            pendingApproval: null,
            hasToolReturn: true,
            runStatus: 'completed',
        })));
    });
    return host.querySelector('[data-settled-action="true"]')?.textContent ?? '';
}

describe('a proposal a later one replaced', () => {
    it('says it was replaced, not rejected', async () => {
        const line = await settledLine(WITHDRAWN_PROPOSAL_NOTE);
        expect(line).toContain('Replaced by a later proposal');
        expect(line).not.toContain('Rejected');
    });

    it('leaves a proposal the user turned down reading as rejected', async () => {
        expect(await settledLine()).toContain('Rejected');
    });
});
