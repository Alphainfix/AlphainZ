/**
 * The conversation's side of "one passage, one highlight".
 *
 * Asked to change a highlight — "make the comment English" — a model that
 * misreads the history proposes the same passage again. `create_highlight`
 * refuses a passage that already carries a highlight and names it, so the
 * model edits that one instead; and a passage whose earlier proposal is still
 * waiting gets the new proposal in its place, so the user decides on one card,
 * not two. Whether two highlights mark one passage is `passageMatch.ts`; the
 * write itself refuses a second one too (`existingHighlights.ts`).
 *
 * Pure: plain records in, matches out.
 */
import { samePassageAt, type Passage, type PassageAnnotation } from '../annotations/passageMatch';

/** The parts of a recorded proposal the check reads. */
export interface ProposalRecord {
    id: string;
    action_type: string;
    status: string;
    proposed_data?: Record<string, any> | null;
}

/** The attachment a highlight proposal targets. */
export interface HighlightTarget {
    library_id?: number | null;
    library_ref?: string | null;
    zotero_key: string;
}

function sameAttachment(ref: any, target: HighlightTarget): boolean {
    if (!ref || ref.zotero_key !== target.zotero_key) return false;
    if (ref.library_ref && target.library_ref) return ref.library_ref === target.library_ref;
    if (ref.library_id != null && target.library_id != null) return Number(ref.library_id) === Number(target.library_id);
    return true;
}

/** A page location's boxes as rectangles, in the extraction frame they were proposed in. */
function proposedRects(location: any): number[][] {
    return (Array.isArray(location?.boxes) ? location.boxes : [])
        .map((box: any) => [box?.l, box?.t, box?.r, box?.b]);
}

/**
 * Highlight proposals still waiting on the user, for this same passage.
 *
 * @param passage.rects  The new highlight's boxes as extracted: the frame the
 *   proposals keep theirs in.
 */
export function waitingProposalsOnPassage(
    records: readonly ProposalRecord[],
    target: HighlightTarget,
    passage: Passage,
): ProposalRecord[] {
    return records.filter((record) => {
        if (record.action_type !== 'create_highlight_annotations' || record.status !== 'pending') return false;
        const data = record.proposed_data ?? {};
        if (!sameAttachment(data.resolved_ref ?? data.requested_ref, target)) return false;
        const items: any[] = Array.isArray(data.items) ? data.items : [];
        return items.some((item) => (Array.isArray(item?.page_locations) ? item.page_locations : [])
            .some((location: any) =>
                location?.page_idx === passage.pageIndex
                && samePassageAt({ text: String(item?.text ?? ''), rects: proposedRects(location) }, passage)));
    });
}

function clip(text: string, max: number): string {
    const flat = String(text).replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * What the model is told when the passage it would highlight already has one:
 * which highlight, and the call that changes it.
 *
 * @param details.byAssistant  Whether the highlight was made by this assistant
 *   rather than by the user, which decides how the model should talk about it.
 * @param details.colour  Its colour, by palette name where it has one.
 */
export function alreadyHighlightedMessage(
    annotation: PassageAnnotation,
    details: { byAssistant: boolean; colour?: string | null },
): string {
    const comment = annotation.comment ? clip(annotation.comment, 160) : '';
    const facts = [
        details.colour || null,
        details.byAssistant ? 'made by you earlier' : "the user's own",
        comment ? `comment “${comment}”` : 'no comment',
    ].filter(Boolean).join(', ');
    const change = `call \`edit_annotations\` with annotation_ids ["${annotation.id}"] — that changes this `
        + 'highlight in place, where a second one would sit on top of it on the same sentence.';
    return `This passage already has a highlight: ${annotation.id} (${facts}). Nothing was written. `
        + (details.byAssistant
            ? `To change its comment, colour or tags, ${change}`
            // Theirs: what they wrote there is not the model's to replace.
            : 'It is the user\'s own, so leave it as it is unless they asked you to change it, and tell '
              + `them the passage is already highlighted. If they did ask, ${change}`);
}
