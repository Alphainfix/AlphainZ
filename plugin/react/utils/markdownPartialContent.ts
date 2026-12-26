/**
 * Remove or complete incomplete markdown fragments that commonly appear while
 * model text is still streaming.
 */
export function processPartialContent(content: string, exportRendering: boolean): string {
    let processed = content;

    // NFC, on screen as in export: NFKC would also fold compatibility characters,
    // turning Chinese full-width punctuation into ASCII (，。！ → ,.!) and
    // superscripts into digits (x² → x2), which changes what the answer says.
    // Zero-width characters and soft hyphens are removed either way.
    void exportRendering;
    processed = processed.normalize("NFC").replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '');

    // A literal `&nbsp;` in an answer kills the whole thread pane: opening a
    // thread whose answer contains one (a model reaching for it to indent
    // sub-bullets inside a table cell) throws `SyntaxError: An invalid or
    // illegal string was specified` from the citation render path and the
    // pane unmounts to white — chat box and all. The entity carries nothing
    // a plain space does not, so answers trade it for one here, the same
    // trade EditNotePreview and GenericAgentActionView already make for the
    // text they render.
    processed = processed.replace(/&nbsp;/g, ' ');

    const boldMarkers = (processed.match(/\*\*/g) || []).length;
    if (boldMarkers % 2 === 1 && !processed.endsWith('**')) {
        processed = processed + '**';
    }

    processed = processed.replace(/`(<citation[^>]*\/?>)`/g, '$1');
    processed = stripPartialTrailingTag(processed);
    processed = stripUnclosedDisplayMath(processed);

    return processed;
}

function stripPartialTrailingTag(content: string): string {
    const partialTagPatterns = [
        /<citation[^>]*$/,
        /<note[^>]*$/,
        /<\/note$/,
        /<[a-z][a-z0-9]*(?:\s+[^>]*)?$/i,
    ];

    for (const pattern of partialTagPatterns) {
        const match = content.match(pattern);
        if (match && match.index !== undefined && match.index + match[0].length === content.length) {
            return content.substring(0, match.index);
        }
    }

    return content;
}

function stripUnclosedDisplayMath(content: string): string {
    const delimiterMatches = Array.from(content.matchAll(/\$\$/g));
    if (delimiterMatches.length % 2 === 0) return content;

    const lastDelimiter = delimiterMatches[delimiterMatches.length - 1];
    if (lastDelimiter.index === undefined) return content;

    return content.substring(0, lastDelimiter.index);
}
