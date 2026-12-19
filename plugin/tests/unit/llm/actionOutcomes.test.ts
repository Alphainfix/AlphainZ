/**
 * Where an earlier change stands, in the history a later answer reads.
 *
 * A run stores one summary line per tool result, and a proposal is decided
 * after the answer that made it. Replayed as stored, an approved highlight would
 * read as one still waiting, and a request to change its comment would get a
 * second highlight on top of the first instead of an edit to it.
 */
import { describe, expect, it } from 'vitest';

import {
    WITHDRAWN_PROPOSAL_NOTE,
    describeActionOutcome,
    wholeAnnotationFailure,
    withActionOutcomes,
    type OutcomeAction,
} from '../../../src/services/llm/actionOutcomes';

const highlight = (over: Partial<OutcomeAction> = {}): OutcomeAction => ({
    id: 'a1',
    run_id: 'run-1',
    toolcall_id: 'call-1',
    action_type: 'create_highlight_annotations',
    status: 'applied',
    result_data: { created: [{ library_id: 1, zotero_key: 'EXIST001' }], failed: [] },
    ...over,
});

describe('describeActionOutcome', () => {
    it('names the annotation an applied highlight became — the id an edit needs', () => {
        expect(describeActionOutcome(highlight())).toBe('APPLIED — added as annotation 1-EXIST001');
    });

    it('prefers the library reference to the numeric id, as the tools do', () => {
        const action = highlight({
            result_data: { created: [{ library_id: 1, library_ref: 'u', zotero_key: 'EXIST001' }], failed: [] },
        });
        expect(describeActionOutcome(action)).toBe('APPLIED — added as annotation u-EXIST001');
    });

    it('calls an applied highlight that created nothing a failure', () => {
        // The executor answers success for the batch and lists failures per item.
        const action = highlight({
            result_data: { created: [], failed: [{ error: 'No boxes for this passage' }] },
        });
        expect(describeActionOutcome(action)).toBe('FAILED — nothing was written: No boxes for this passage');
    });

    it('says what is still waiting, rejected, withdrawn, undone or failed', () => {
        expect(describeActionOutcome(highlight({ status: 'pending' }))).toMatch(/^PROPOSED — still waiting/);
        expect(describeActionOutcome(highlight({ status: 'rejected' }))).toBe('REJECTED by the user — nothing was written');
        expect(describeActionOutcome(highlight({ status: 'rejected', error_message: WITHDRAWN_PROPOSAL_NOTE })))
            .toBe('WITHDRAWN — replaced by a later proposal; nothing was written');
        expect(describeActionOutcome(highlight({ status: 'undone', result_data: null })))
            .toBe('UNDONE — the user removed it; it is no longer in the document');
        // A failed apply keeps no result.
        expect(describeActionOutcome(highlight({ status: 'error', result_data: null, error_message: 'disk full' })))
            .toBe('FAILED — nothing was written: disk full');
    });

    it('keeps a highlight whose undo failed in place, with its id', () => {
        // A failed undo keeps the result of the change it could not take back.
        expect(describeActionOutcome(highlight({ status: 'error', error_message: 'The item is locked.' })))
            .toBe("APPLIED — added as annotation 1-EXIST001; the user's undo of it failed: The item is locked.");
    });

    it('says what undoing put back, by what the change was', () => {
        const edit: OutcomeAction = {
            action_type: 'edit_annotations',
            status: 'undone',
            proposed_data: { operation: 'edit', edits: [{ annotation_refs: [{ library_id: 1, zotero_key: 'EXIST001' }], patch: { comment: 'x' } }] },
            result_data: null,
        };
        expect(describeActionOutcome(edit))
            .toBe('UNDONE — the user reverted this change; what it changed is back as it was');

        const deletion: OutcomeAction = {
            ...edit,
            proposed_data: { operation: 'delete', annotation_refs: [{ library_id: 1, zotero_key: 'EXIST001' }, { library_id: 1, library_ref: 'u', zotero_key: 'UNDONE01' }] },
        };
        expect(describeActionOutcome(deletion))
            .toBe('UNDONE — the user restored 1-EXIST001, u-UNDONE01; back in the document');
        expect(describeActionOutcome({ ...deletion, proposed_data: { operation: 'delete', annotation_refs: [] } }))
            .toBe('UNDONE — the user restored what it deleted; back in the document');
        expect(describeActionOutcome({ ...deletion, proposed_data: null }))
            .toBe('UNDONE — the user reverted this change; what it changed is back as it was');

        expect(describeActionOutcome({ action_type: 'create_note', status: 'undone' }))
            .toBe('UNDONE — the user removed it; it is no longer in the library');
        expect(describeActionOutcome({ action_type: 'edit_metadata', status: 'undone' }))
            .toBe('UNDONE — the user reverted this change; what it changed is back as it was');
    });

    it('keeps an edit whose undo failed as changed', () => {
        const edit: OutcomeAction = {
            action_type: 'edit_annotations',
            status: 'error',
            error_message: 'Undo failed',
            result_data: { operation: 'edit', applied_refs: [{ library_id: 1, zotero_key: 'EXIST001' }] },
        };
        expect(describeActionOutcome(edit)).toBe("APPLIED — changed 1-EXIST001; the user's undo of it failed: Undo failed");
        expect(describeActionOutcome({ ...edit, error_message: null })).toBe("APPLIED — changed 1-EXIST001; the user's undo of it failed");
    });

    it('names what an annotation edit changed', () => {
        const edit: OutcomeAction = {
            action_type: 'edit_annotations',
            status: 'applied',
            result_data: { operation: 'update', applied_refs: [{ library_id: 1, zotero_key: 'EXIST001' }] },
        };
        expect(describeActionOutcome(edit)).toBe('APPLIED — changed 1-EXIST001');
        expect(describeActionOutcome({ ...edit, result_data: { ...edit.result_data, operation: 'delete' } }))
            .toBe('APPLIED — deleted 1-EXIST001');
    });
});

describe('wholeAnnotationFailure', () => {
    it('is the first reason when nothing was created', () => {
        expect(wholeAnnotationFailure('create_highlight_annotations', { created: [], failed: [{ error: 'x' }, { error: 'y' }] }))
            .toBe('x');
    });

    it('is nothing when anything was created, when nothing failed, or for other actions', () => {
        expect(wholeAnnotationFailure('create_highlight_annotations', { created: [{}], failed: [{ error: 'x' }] })).toBeNull();
        expect(wholeAnnotationFailure('create_highlight_annotations', { created: [], failed: [] })).toBeNull();
        expect(wholeAnnotationFailure('edit_metadata', { created: [], failed: [{ error: 'x' }] })).toBeNull();
        expect(wholeAnnotationFailure('create_highlight_annotations', undefined)).toBeNull();
    });
});

describe('withActionOutcomes', () => {
    const transcript = () => [
        { kind: 'request', parts: [{ part_kind: 'user-prompt', content: 'highlight the key sentence' }] },
        { kind: 'response', parts: [{ part_kind: 'tool-call', tool_call_id: 'call-1', tool_name: 'create_highlight' }] },
        {
            kind: 'request',
            parts: [
                { part_kind: 'tool-return', tool_call_id: 'call-1', content: 'p.2 · s80 · “The key sentence.”' },
                { part_kind: 'tool-return', tool_call_id: 'call-2', content: '3 results' },
            ],
        },
    ];

    it('puts the outcome in front of the stored line, so pruning a long result clips the summary instead', () => {
        const replayed = withActionOutcomes(transcript(), [highlight()])!;
        expect((replayed[2].parts![0] as any).content).toBe(
            '[now: APPLIED — added as annotation 1-EXIST001] p.2 · s80 · “The key sentence.”',
        );
    });

    it('leaves every other line exactly as it was stored, and does not touch the stored copy', () => {
        const stored = transcript();
        const replayed = withActionOutcomes(stored, [highlight()])!;
        expect(replayed[0]).toBe(stored[0]);
        expect(replayed[1]).toBe(stored[1]);
        expect(replayed[2].parts![1]).toBe(stored[2].parts[1]);
        expect((stored[2].parts[0] as any).content).toBe('p.2 · s80 · “The key sentence.”');
    });

    it('joins several records of one call', () => {
        const replayed = withActionOutcomes(transcript(), [
            highlight({ id: 'a1', status: 'rejected' }),
            highlight({ id: 'a2', status: 'pending' }),
        ])!;
        expect((replayed[2].parts![0] as any).content).toMatch(/^\[now: REJECTED by the user — nothing was written; PROPOSED — still waiting/);
    });

    it('returns the transcript itself when no record belongs to a call', () => {
        const stored = transcript();
        expect(withActionOutcomes(stored, [])).toBe(stored);
        expect(withActionOutcomes(stored, [highlight({ toolcall_id: null })])).toBe(stored);
        expect(withActionOutcomes(undefined, [highlight()])).toBeUndefined();
    });
});
