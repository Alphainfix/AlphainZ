/**
 * Where an earlier change to the library stands now, for the history a later
 * answer reads.
 *
 * A run stores one summary line in place of each tool result (`summarizeToolResult`
 * in the model layer), so a later answer reads a highlight as `p.2 · s80 · “…”`
 * and nothing about whether it was written. It could not say anyway: a proposal
 * is decided after the answer that made it — the user applies the card, rejects
 * it, undoes it later. Read without its outcome, an approved highlight looks
 * like one still waiting, and "make it English" gets a second highlight on top
 * of the first instead of an edit to it.
 *
 * So each replayed result of a write carries what its action record says now,
 * and the id of what it made — the id `edit_annotations` needs.
 *
 * Pure: records in, text out.
 */
import {
    editAnnotationsTargets,
    type EditAnnotationsProposedData,
} from '@beaver/agent-core/types/agentActions/editAnnotations';

/** The parts of an action record the outcome is read from. */
export interface OutcomeAction {
    id?: string;
    run_id?: string;
    toolcall_id?: string | null;
    action_type: string;
    status: string;
    proposed_data?: Record<string, any> | null;
    result_data?: Record<string, any> | null;
    error_message?: string | null;
}

/**
 * Written as a withdrawn proposal's `error_message`: the user did not reject it;
 * a later proposal for the same passage took its place.
 */
export const WITHDRAWN_PROPOSAL_NOTE = 'Withdrawn: replaced by a later proposal for the same passage.';

const ANNOTATION_CREATORS = new Set(['create_highlight_annotations', 'create_note_annotations']);

/** Writes whose undo removes what they made, rather than putting back what they changed. */
const LIBRARY_CREATORS = new Set(['create_item', 'create_note', 'create_collection']);

/** Longest stretch of an error carried into the history. */
const MAX_REASON_CHARS = 160;

function clip(text: string, max = MAX_REASON_CHARS): string {
    const flat = String(text).replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** `u-ABCD1234` from a stored reference, or null when it does not name an item. */
function objectId(ref: any): string | null {
    const key = typeof ref?.zotero_key === 'string' ? ref.zotero_key : '';
    if (!key) return null;
    const library = typeof ref.library_ref === 'string' && ref.library_ref
        ? ref.library_ref
        : ref.library_id;
    return library !== undefined && library !== null && library !== '' ? `${library}-${key}` : null;
}

function listIds(ids: string[]): string {
    return ids.join(', ');
}

/**
 * Why an annotation write that reported success wrote nothing, or null.
 *
 * The annotation executors answer success for the batch and list failures per
 * item, so a highlight that could not be placed at all comes back as a success
 * with nothing created.
 */
export function wholeAnnotationFailure(
    actionType: string,
    resultData: Record<string, any> | null | undefined,
): string | null {
    if (!ANNOTATION_CREATORS.has(actionType) || !resultData) return null;
    const created = Array.isArray(resultData.created) ? resultData.created : [];
    const failed = Array.isArray(resultData.failed) ? resultData.failed : [];
    if (created.length > 0 || failed.length === 0) return null;
    const reason = failed.map((entry: any) => entry?.error).find((error: unknown) => typeof error === 'string' && error);
    return reason ? String(reason) : 'the annotation could not be placed';
}

function appliedOutcome(action: OutcomeAction): string {
    const data = action.result_data ?? {};

    if (ANNOTATION_CREATORS.has(action.action_type)) {
        const whole = wholeAnnotationFailure(action.action_type, data);
        if (whole) return `FAILED — nothing was written: ${clip(whole)}`;
        const ids = (Array.isArray(data.created) ? data.created : [])
            .map(objectId)
            .filter((id: string | null): id is string => !!id);
        const noun = ids.length === 1 ? 'annotation' : 'annotations';
        const failed = Array.isArray(data.failed) ? data.failed : [];
        const partial = failed.length > 0
            ? `; ${failed.length} more could not be placed: ${clip(String(failed[0]?.error ?? 'unknown error'))}`
            : '';
        return ids.length > 0
            ? `APPLIED — added as ${noun} ${listIds(ids)}${partial}`
            : `APPLIED — added${partial}`;
    }

    if (action.action_type === 'edit_annotations') {
        const ids = (Array.isArray(data.applied_refs) ? data.applied_refs : [])
            .map(objectId)
            .filter((id: string | null): id is string => !!id);
        const verb = data.operation === 'delete' ? 'deleted' : 'changed';
        return ids.length > 0 ? `APPLIED — ${verb} ${listIds(ids)}` : `APPLIED — ${verb}`;
    }

    const id = objectId(data);
    return id ? `APPLIED — in the library as ${id}` : 'APPLIED — this change is in the library';
}

/**
 * What an undo left behind. It takes away what a creation added, but an edit's
 * undo puts the old values back, and a deletion's brings the annotations back.
 */
function undoneOutcome(action: OutcomeAction): string {
    if (ANNOTATION_CREATORS.has(action.action_type)) {
        return 'UNDONE — the user removed it; it is no longer in the document';
    }
    if (LIBRARY_CREATORS.has(action.action_type)) {
        return 'UNDONE — the user removed it; it is no longer in the library';
    }
    if (action.action_type === 'edit_annotations' && action.proposed_data?.operation === 'delete') {
        // The undo clears the result, so the deleted ones are named from the proposal.
        const ids = editAnnotationsTargets(action.proposed_data as EditAnnotationsProposedData)
            .map(objectId)
            .filter((id: string | null): id is string => !!id);
        return ids.length > 0
            ? `UNDONE — the user restored ${listIds(ids)}; back in the document`
            : 'UNDONE — the user restored what it deleted; back in the document';
    }
    return 'UNDONE — the user reverted this change; what it changed is back as it was';
}

/** One action's outcome, in the PROPOSED / APPLIED words the result `status` uses. */
export function describeActionOutcome(action: OutcomeAction): string {
    switch (action.status) {
        case 'applied':
            return appliedOutcome(action);
        case 'pending':
            return "PROPOSED — still waiting for the user's decision; nothing has been written";
        case 'rejected':
            return action.error_message === WITHDRAWN_PROPOSAL_NOTE
                ? 'WITHDRAWN — replaced by a later proposal; nothing was written'
                : 'REJECTED by the user — nothing was written';
        case 'undone':
            return undoneOutcome(action);
        case 'error':
            // A failed apply keeps no result; a failed undo keeps the result of
            // the change it could not take back, which is still in place.
            if (action.result_data != null) {
                return `${appliedOutcome(action)}; the user's undo of it failed${action.error_message ? `: ${clip(action.error_message)}` : ''}`;
            }
            return `FAILED — nothing was written${action.error_message ? `: ${clip(action.error_message)}` : ''}`;
        default:
            return action.status.toUpperCase();
    }
}

interface PartLike {
    part_kind: string;
    tool_call_id?: string;
    content?: unknown;
}

interface MessageLike {
    kind: string;
    parts?: PartLike[];
}

/**
 * The transcript with each write's stored result followed by where it stands.
 *
 * Copies; the stored messages are not touched. A result is extended only when
 * its call made an action record, so every other line replays exactly as it was
 * stored, and the history only changes when a decision does.
 */
export function withActionOutcomes<M extends MessageLike>(
    messages: M[] | undefined,
    actions: readonly OutcomeAction[],
): M[] | undefined {
    if (!messages || actions.length === 0) return messages;

    const byCall = new Map<string, OutcomeAction[]>();
    for (const action of actions) {
        if (!action.toolcall_id) continue;
        const list = byCall.get(action.toolcall_id) ?? [];
        list.push(action);
        byCall.set(action.toolcall_id, list);
    }
    if (byCall.size === 0) return messages;

    return messages.map((message) => {
        if (message.kind !== 'request' || !message.parts?.some((part) =>
            part.part_kind === 'tool-return' && part.tool_call_id && byCall.has(part.tool_call_id))) {
            return message;
        }
        return {
            ...message,
            parts: message.parts.map((part) => {
                const recorded = part.part_kind === 'tool-return' && part.tool_call_id
                    ? byCall.get(part.tool_call_id)
                    : undefined;
                if (!recorded) return part;
                const outcome = recorded.map(describeActionOutcome).join('; ');
                const stored = typeof part.content === 'string'
                    ? part.content
                    : JSON.stringify(part.content ?? null);
                // First, so a long result clipped in an old run loses its own tail rather than this.
                return { ...part, content: `[now: ${outcome}] ${stored}` };
            }),
        };
    });
}
