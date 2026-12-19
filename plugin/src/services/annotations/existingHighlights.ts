/**
 * The highlights an attachment already carries, and the check a new highlight
 * goes through before it is written.
 *
 * Asked to change a highlight — "make the comment English" — a model that
 * misreads the history proposes the same passage again, and the user ends up
 * with two highlights stacked on one sentence: the one they meant to change,
 * unchanged, and a copy that hides it.
 */
import { logger } from '@beaver/agent-core/platform/logger';
import {
    ALPHAIN_ANCHOR_AUTHOR,
    BEAVER_CITATION_ANNOTATION_AUTHOR,
    BEAVER_VISUALIZER_ANNOTATION_AUTHOR,
} from '../../constants/annotations';
import { modelObjectId } from '../../utils/libraryIdentity';
import { annotationOnPassage, type Passage, type PassageAnnotation, type Rect } from './passageMatch';

/**
 * Highlights by these authors are not marks on a passage: the anchor a
 * conversation started from a selection leaves on that selection, and the
 * temporary ones a citation preview or the extraction view draws.
 */
export const NOT_A_PASSAGE_MARK: ReadonlySet<string> = new Set([
    ALPHAIN_ANCHOR_AUTHOR,
    // The anchor's author under the plugin's previous name.
    'AlphainReader Chat',
    BEAVER_CITATION_ANNOTATION_AUTHOR,
    BEAVER_VISUALIZER_ANNOTATION_AUTHOR,
]);

function positionOf(annotation: any): { pageIndex: number | null; rects: Rect[] | null } {
    try {
        const position = JSON.parse(annotation.annotationPosition || '{}');
        return {
            pageIndex: typeof position.pageIndex === 'number' ? position.pageIndex : null,
            rects: Array.isArray(position.rects) ? position.rects : null,
        };
    } catch {
        // An unreadable position cannot match a page; the annotation is skipped.
        return { pageIndex: null, rects: null };
    }
}

/**
 * Whether Zotero lets this user change the annotation. One it does not —
 * embedded in the PDF file, or another member's in a group library — is not
 * the user's to change: a highlight of their own beside it is not a copy, and
 * the advice a refusal gives, to edit that highlight instead, could not be
 * followed. An answer the check cannot give counts as editable.
 */
function changeableByUser(annotation: any): boolean {
    try {
        if (annotation.annotationIsExternal) return false;
        return typeof annotation.isEditable === 'function' ? annotation.isEditable('edit') !== false : true;
    } catch {
        return true;
    }
}

/**
 * The annotations on an attachment that a new highlight could duplicate, as the
 * check reads them: ones in the trash are left out, and so are ones the user
 * cannot change (`changeableByUser`).
 *
 * Never throws: a lookup that fails leaves the check out, and the highlight goes
 * ahead as it would have without it.
 */
export async function highlightsOnAttachment(attachment: Zotero.Item): Promise<PassageAnnotation[]> {
    try {
        if (typeof (attachment as any)?.getAnnotations !== 'function') return [];
        await Zotero.Items.loadDataTypes([attachment], ['primaryData', 'childItems']);
        const all: any[] = attachment.getAnnotations();
        if (all.length === 0) return [];
        await Zotero.Items.loadDataTypes(all, ['primaryData', 'annotation', 'annotationDeferred']);
        const annotations = all.filter(changeableByUser);
        return annotations.map((annotation) => ({
            id: modelObjectId(annotation.libraryID, annotation.key),
            type: String(annotation.annotationType ?? ''),
            ...positionOf(annotation),
            text: String(annotation.annotationText ?? ''),
            authorName: annotation.annotationAuthorName ?? '',
            color: annotation.annotationColor ?? null,
            comment: annotation.annotationComment ?? null,
        }));
    } catch (error) {
        logger(`highlightsOnAttachment: could not read the attachment's annotations: ${error}`, 2);
        return [];
    }
}

/**
 * Thrown in place of writing a highlight on a passage that already has one. Its
 * message is what the refused write's record says: which highlight is there.
 */
export class HighlightExistsError extends Error {
    readonly code = 'already_highlighted' as const;
    readonly annotation: PassageAnnotation;

    constructor(annotation: PassageAnnotation) {
        super(`This passage already has a highlight, ${annotation.id}; a second one was not added on top of it.`);
        this.name = 'HighlightExistsError';
        this.annotation = annotation;
    }
}

/**
 * Refuse a highlight on a passage that already has one.
 *
 * Checked at the write because every highlight passes through it, whoever
 * approved it and from where. A proposal checked when it was made can still be
 * approved after another one for the same passage was written: two
 * conversations about one paper, a card the user applies after a later proposal
 * replaced it, an approval that lands while the next proposal is being made.
 *
 * @param passage.rects  The new highlight's rectangles, in Zotero's annotation frame.
 */
export async function refuseHighlightOnHighlight(attachment: Zotero.Item, passage: Passage): Promise<void> {
    const existing = annotationOnPassage(await highlightsOnAttachment(attachment), passage, NOT_A_PASSAGE_MARK);
    if (existing) {
        logger(`refuseHighlightOnHighlight: ${existing.id} already highlights this passage; not writing another`, 2);
        throw new HighlightExistsError(existing);
    }
}
