/**
 * One passage, one highlight.
 *
 * Asked to change a highlight's comment, a model that reads the highlight it
 * made earlier as still waiting — a history that says nothing about it being
 * approved — proposes the same sentence again, and approving that too would
 * leave two highlights on the sentence, the old one unchanged.
 *
 * Three things keep that from happening: an earlier write replays with where it
 * stands now and the id of what it made; a passage that already has a highlight
 * is refused with that highlight's id, so the next call is an edit; and a
 * proposal still waiting for the same passage is withdrawn once a new one takes
 * its place, so only one can be applied.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/services/systemNotifications', () => ({
    notifyApprovalRequest: vi.fn(),
    notifyUserQuestion: vi.fn(),
}));
vi.mock('@beaver/agent-core/transport/clients/agentActionsService', () => ({
    agentActionsService: {
        acknowledgeActions: vi.fn().mockRejectedValue(new Error('User not authenticated')),
        updateAction: vi.fn().mockResolvedValue({ success: true, errors: [] }),
    },
}));

import { currentThreadNameAtom, threadRunsAtom } from '@beaver/agent-core/run-state/atoms';
import { priorRunsForThreadForTest, writeTools } from '../../../react/atoms/executeLocalRun';
import {
    answeredApprovalIdsAtom,
    inFlightAgentActionIdsAtom,
    pendingApprovalsAtom,
    threadAgentActionsAtom,
} from '../../../react/agents/agentActions';
import {
    isLocalApprovalWaiting,
    resolveAllLocalApprovals,
    resolveLocalApproval,
} from '../../../react/utils/localApprovals';
import { WITHDRAWN_PROPOSAL_NOTE } from '../../../src/services/llm/actionOutcomes';
import { store } from '../../../react/store';
import { deferredToolPreferencesAtom } from '../../../react/atoms/deferredToolPreferences';

function withPreference(group: string, preference: string): () => void {
    const current: any = store.get(deferredToolPreferencesAtom as any);
    store.set(deferredToolPreferencesAtom as any, {
        ...current,
        groupPreferences: { ...current.groupPreferences, [group]: preference },
    } as any);
    return () => store.set(deferredToolPreferencesAtom as any, current);
}

const PAGE_TEXT = 'The waggle dance tells nestmates how far away the food source lies.';
const OTHER_TEXT = 'Recruits then fly the distance the dance encoded.';

function makeProvider(execute: (payload: any) => any = () => ({ success: true, result_data: {} })) {
    return {
        zotero_document_request: {
            handle: async () => ({
                result: {
                    document: {
                        pages: [{
                            index: 0,
                            label: '1',
                            items: [{
                                sentences: [
                                    { id: 's1', text: PAGE_TEXT, bboxes: [[10, 20, 300, 32]] },
                                    { id: 's2', text: OTHER_TEXT, bboxes: [[10, 34, 280, 46]] },
                                ],
                            }],
                        }],
                    },
                },
            }),
        },
        agent_action_execute: { handle: async (payload: any) => execute(payload) },
    };
}

function tools(execute?: (payload: any) => any, runId = 'run-2') {
    return writeTools(makeProvider(execute), store.set, new Map(), runId, () => false, 'thread-1');
}

/** The annotations Zotero holds on the attachment, as the duplicate check reads them. */
let annotationsOnFile: any[] = [];

/**
 * The attachment's file. Without one the page geometry cannot be read, and the
 * check compares text alone.
 */
let attachmentPath: string | null = null;
const PAGE_GEOMETRY = { viewBox: [0, 0, 612, 792], width: 612, height: 792, rotation: 0 };

/** Where Zotero stores the lines of s1 and s2 on that page. */
const S1_RECT = [10, 760, 300, 772];
const S2_RECT = [10, 746, 280, 758];

const zoteroHighlight = (over: Record<string, unknown> = {}) => ({
    libraryID: 1,
    key: 'EXIST001',
    annotationType: 'highlight',
    annotationPosition: JSON.stringify({ pageIndex: 0, rects: [S1_RECT] }),
    annotationText: PAGE_TEXT,
    annotationAuthorName: 'AlphainZ',
    annotationColor: '#ffd400',
    annotationComment: '这句话给出了距离。',
    ...over,
});

const records = (): any[] => store.get(threadAgentActionsAtom);
const card = (toolCallId: string) =>
    [...store.get(pendingApprovalsAtom).values()].find((approval: any) => approval.toolcallId === toolCallId);

beforeEach(async () => {
    (Zotero as any).AlphainZ = {
        data: { env: 'test' },
        documentCache: { getMetadata: async () => ({ pages: [PAGE_GEOMETRY] }) },
    };
    (Zotero as any).Libraries = { ...((Zotero as any).Libraries ?? {}), userLibraryID: 1 };
    annotationsOnFile = [];
    attachmentPath = null;
    (Zotero as any).Items = {
        ...((Zotero as any).Items ?? {}),
        getByLibraryAndKeyAsync: async (libraryID: number, key: string) => ({
            libraryID,
            key,
            isAttachment: () => true,
            isPDFAttachment: () => true,
            getFilePathAsync: async () => attachmentPath,
            getAnnotations: () => annotationsOnFile,
        }),
        loadDataTypes: async () => {},
    };
    resolveAllLocalApprovals('test reset');
    await new Promise((resolve) => setTimeout(resolve, 0));
    store.set(threadAgentActionsAtom, []);
    store.set(pendingApprovalsAtom, new Map());
    store.set(inFlightAgentActionIdsAtom, new Set<string>());
    store.set(answeredApprovalIdsAtom, new Set<string>());
    store.set(threadRunsAtom, [{ id: 'run-1', thread_id: 'thread-1', status: 'completed', user_prompt: {} } as any]);
    store.set(currentThreadNameAtom, 'Bee paper');
});

describe('a passage that already has a highlight', () => {
    it('is refused with that highlight\'s id, and nothing is proposed', async () => {
        annotationsOnFile = [zoteroHighlight()];

        await expect(
            tools().create_highlight(
                { attachment_id: 'u-ATTACH01', locator: 's1', comment: 'This sentence gives the distance.' },
                { toolCallId: 'call-2' },
            ),
        ).rejects.toThrow(/This passage already has a highlight: u-EXIST001 \(yellow, made by you earlier, comment “这句话给出了距离。”\)/);

        expect(records()).toHaveLength(0);
        expect(store.get(pendingApprovalsAtom).size).toBe(0);
    });

    it('points at edit_annotations for the change that was meant', async () => {
        annotationsOnFile = [zoteroHighlight({ annotationAuthorName: '' })];
        await expect(
            tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' }),
        ).rejects.toThrow(/the user's own[\s\S]*`edit_annotations` with annotation_ids \["u-EXIST001"\]/);
    });

    it('counts a highlight signed "Beaver" as the assistant\'s own', async () => {
        annotationsOnFile = [zoteroHighlight({ annotationAuthorName: 'Beaver' })];
        await expect(
            tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' }),
        ).rejects.toThrow(/made by you earlier/);
    });

    it('does not count the anchor a selection conversation leaves on its passage', async () => {
        annotationsOnFile = [zoteroHighlight({ annotationAuthorName: 'AlphainZ Chat', annotationColor: '#e56eee' })];
        const result: any = await tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' });
        expect(result.status).toMatch(/^PROPOSED/);
    });

    it('lets a highlight through beside one the user cannot change', async () => {
        // Embedded in the PDF file, or another member's in a group library.
        annotationsOnFile = [zoteroHighlight({ annotationIsExternal: true, annotationAuthorName: 'Jane Doe' })];
        const beside: any = await tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' });
        expect(beside.status).toMatch(/^PROPOSED/);

        annotationsOnFile = [zoteroHighlight({ annotationAuthorName: '', isEditable: () => false })];
        const besideTheirs: any = await tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's2' }, { toolCallId: 'call-3' });
        expect(besideTheirs.status).toMatch(/^PROPOSED/);
    });

    it('lets a different sentence on the same page through', async () => {
        annotationsOnFile = [zoteroHighlight()];
        const result: any = await tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's2' }, { toolCallId: 'call-2' });
        expect(result.status).toMatch(/^PROPOSED/);
    });
});

describe('where the new highlight would land', () => {
    beforeEach(() => {
        attachmentPath = '/local/bee.pdf';
    });

    it('refuses a quote of part of a sentence that already has a highlight', async () => {
        // The quote is placed on its whole sentence, which is highlighted.
        annotationsOnFile = [zoteroHighlight()];
        await expect(
            tools().create_highlight({ attachment_id: 'u-ATTACH01', text: 'tells nestmates how far away' }, { toolCallId: 'call-2' }),
        ).rejects.toThrow(/This passage already has a highlight: u-EXIST001/);
        expect(records()).toHaveLength(0);
    });

    it('refuses the whole sentence where its highlight kept only the words quoted for it', async () => {
        annotationsOnFile = [zoteroHighlight({ annotationText: 'tells nestmates how far away' })];
        await expect(
            tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' }),
        ).rejects.toThrow(/This passage already has a highlight: u-EXIST001/);
    });

    it('lets the same sentence through where the highlight is on another copy of it', async () => {
        annotationsOnFile = [zoteroHighlight({ annotationPosition: JSON.stringify({ pageIndex: 0, rects: [[10, 400, 300, 412]] }) })];
        const result: any = await tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' });
        expect(result.status).toMatch(/^PROPOSED/);
    });

    it('lets a sentence through beside the highlighted line below it', async () => {
        annotationsOnFile = [zoteroHighlight({
            key: 'S2HIGHLT',
            annotationText: OTHER_TEXT,
            annotationPosition: JSON.stringify({ pageIndex: 0, rects: [S2_RECT] }),
        })];
        const result: any = await tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' });
        expect(result.status).toMatch(/^PROPOSED/);
    });

    it('compares the text where a highlight has no position', async () => {
        annotationsOnFile = [zoteroHighlight({ annotationPosition: JSON.stringify({ pageIndex: 0 }) })];
        await expect(
            tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' }),
        ).rejects.toThrow(/u-EXIST001/);
    });
});

describe('a passage whose earlier proposal is still waiting', () => {
    it('gets the new proposal in place of the old one', async () => {
        await tools(undefined, 'run-1').create_highlight(
            { attachment_id: 'u-ATTACH01', locator: 's1', comment: '中文评论' },
            { toolCallId: 'call-1' },
        );
        const oldId = card('call-1')!.actionId;
        expect(isLocalApprovalWaiting(oldId)).toBe(true);

        const result: any = await tools().create_highlight(
            { attachment_id: 'u-ATTACH01', locator: 's1', comment: 'English comment' },
            { toolCallId: 'call-2' },
        );

        expect(result.status).toMatch(/^PROPOSED/);
        expect(result.replaced_earlier_proposal).toMatch(/withdrawn/);
        // The old card is gone and its waiter released without writing…
        expect(isLocalApprovalWaiting(oldId)).toBe(false);
        await vi.waitFor(() => expect(card('call-1')).toBeUndefined());
        // …its record says withdrawn, not rejected by the user…
        const old = records().find((record) => record.id === oldId)!;
        expect(old).toMatchObject({ status: 'rejected', error_message: WITHDRAWN_PROPOSAL_NOTE });
        // …and the new one is the only one left to decide on.
        expect(card('call-2')).toBeDefined();
        expect(records().filter((record) => record.status === 'pending')).toHaveLength(1);
    });

    it('is replaced by a later quote of part of the same sentence', async () => {
        await tools(undefined, 'run-1').create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-1' });
        const oldId = card('call-1')!.actionId;

        const result: any = await tools().create_highlight(
            { attachment_id: 'u-ATTACH01', text: 'how far away the food source lies' },
            { toolCallId: 'call-2' },
        );

        expect(result.replaced_earlier_proposal).toMatch(/withdrawn/);
        expect(records().find((record) => record.id === oldId)).toMatchObject({
            status: 'rejected',
            error_message: WITHDRAWN_PROPOSAL_NOTE,
        });
    });

    it('stays when the later proposal is for the next sentence', async () => {
        await tools(undefined, 'run-1').create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-1' });
        const oldId = card('call-1')!.actionId;

        const result: any = await tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's2' }, { toolCallId: 'call-2' });

        expect(result.replaced_earlier_proposal).toBeUndefined();
        expect(isLocalApprovalWaiting(oldId)).toBe(true);
    });

    it('leaves the earlier one alone when the user has already answered it', async () => {
        const executed: any[] = [];
        const slowWrite = new Promise<void>(() => {});
        const t1 = tools((payload) => { executed.push(payload); return slowWrite; }, 'run-1');
        await t1.create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-1' });
        const oldId = card('call-1')!.actionId;
        // Approved: its write is under way, still pending until it lands.
        resolveLocalApproval(oldId, true);
        await vi.waitFor(() => expect(executed).toHaveLength(1));

        const result: any = await tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' });

        expect(result.replaced_earlier_proposal).toBeUndefined();
        expect(records().find((record) => record.id === oldId)!.status).toBe('pending');
    });

    it('leaves the earlier one standing when the new proposal fails', async () => {
        await tools(undefined, 'run-1').create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-1' });
        const oldId = card('call-1')!.actionId;

        // Applied without asking, so the new one's failure is known at once.
        const restore = withPreference('annotations', 'always_apply');
        try {
            const result: any = await tools(() => ({ success: false, error: 'locked' })).create_highlight(
                { attachment_id: 'u-ATTACH01', locator: 's1' },
                { toolCallId: 'call-2' },
            );
            expect(result.status).toBe('FAILED — nothing was written: locked');
            expect(result.replaced_earlier_proposal).toBeUndefined();
            expect(records().find((record) => record.id === oldId)!.status).toBe('pending');
            expect(isLocalApprovalWaiting(oldId)).toBe(true);
        } finally {
            restore();
        }
    });

    it('is withdrawn too when the new one is applied without asking', async () => {
        await tools(undefined, 'run-1').create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-1' });
        const oldId = card('call-1')!.actionId;

        const restore = withPreference('annotations', 'always_apply');
        try {
            const result: any = await tools(() => ({
                success: true,
                result_data: { created: [{ library_id: 1, zotero_key: 'NEWKEY01' }], failed: [] },
            })).create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' });
            expect(result.status).toMatch(/^APPLIED/);
            expect(result.replaced_earlier_proposal).toMatch(/withdrawn/);
            // Applying the old one too would have stacked a second highlight.
            expect(records().find((record) => record.id === oldId)).toMatchObject({
                status: 'rejected',
                error_message: WITHDRAWN_PROPOSAL_NOTE,
            });
        } finally {
            restore();
        }
    });

    it('only withdraws proposals of this conversation', async () => {
        await writeTools(makeProvider(), store.set, new Map(), 'run-other', () => false, 'thread-other')
            .create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-other' });
        const otherId = card('call-other')!.actionId;

        await tools().create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' });

        expect(isLocalApprovalWaiting(otherId)).toBe(true);
        expect(records().find((record) => record.id === otherId)!.status).toBe('pending');
    });
});

describe('a write that created nothing', () => {
    it('is recorded as failed, not applied', async () => {
        await tools(() => ({
            success: true,
            result_data: { created: [], failed: [{ error: 'Could not place the highlight on page 1' }] },
        })).create_highlight({ attachment_id: 'u-ATTACH01', locator: 's1' }, { toolCallId: 'call-2' });
        const id = card('call-2')!.actionId;

        resolveLocalApproval(id, true);

        await vi.waitFor(() => expect(records().find((record) => record.id === id)!.status).toBe('error'));
        const record = records().find((r) => r.id === id)!;
        expect(record.error_message).toBe('Could not place the highlight on page 1');
        // No result on an errored record: one that carries a result reads as a
        // failed undo, and its Try Again would undo instead of applying.
        expect(record.result_data).toBeUndefined();
    });
});

describe('the history a later answer reads', () => {
    it('replays an approved highlight as applied, with the annotation it became', async () => {
        store.set(threadAgentActionsAtom, [{
            id: 'local-action-1',
            run_id: 'run-1',
            toolcall_id: 'call-1',
            action_type: 'create_highlight_annotations',
            status: 'applied',
            proposed_data: {},
            result_data: { created: [{ library_id: 1, library_ref: 'u', zotero_key: 'EXIST001' }], failed: [] },
        } as any]);
        store.set(threadRunsAtom, [{
            id: 'run-1',
            thread_id: 'thread-1',
            status: 'completed',
            user_prompt: { content: 'highlight the key sentence' },
            model_messages: [
                { kind: 'response', parts: [{ part_kind: 'tool-call', tool_call_id: 'call-1', tool_name: 'create_highlight' }] },
                { kind: 'request', parts: [{ part_kind: 'tool-return', tool_call_id: 'call-1', content: 'p.1 · s1 · “The waggle dance…”' }] },
            ],
        } as any]);

        const prior = priorRunsForThreadForTest(store.get, { id: 'run-2', thread_id: 'thread-1' } as any);

        expect((prior[0].model_messages as any[])[1].parts[0].content).toBe(
            '[now: APPLIED — added as annotation u-EXIST001] p.1 · s1 · “The waggle dance…”',
        );
    });

    it('replays a highlight the user undid as gone from the document', async () => {
        // An undo clears the result, and the highlight with it.
        store.set(threadAgentActionsAtom, [{
            id: 'local-action-1',
            run_id: 'run-1',
            toolcall_id: 'call-1',
            action_type: 'create_highlight_annotations',
            status: 'undone',
            proposed_data: {},
        } as any]);
        store.set(threadRunsAtom, [{
            id: 'run-1',
            thread_id: 'thread-1',
            status: 'completed',
            user_prompt: { content: 'highlight the key sentence' },
            model_messages: [
                { kind: 'response', parts: [{ part_kind: 'tool-call', tool_call_id: 'call-1', tool_name: 'create_highlight' }] },
                { kind: 'request', parts: [{ part_kind: 'tool-return', tool_call_id: 'call-1', content: 'p.1 · s1 · “The waggle dance…”' }] },
            ],
        } as any]);

        const prior = priorRunsForThreadForTest(store.get, { id: 'run-2', thread_id: 'thread-1' } as any);

        expect((prior[0].model_messages as any[])[1].parts[0].content).toBe(
            '[now: UNDONE — the user removed it; it is no longer in the document] p.1 · s1 · “The waggle dance…”',
        );
    });
});
