/**
 * An MCP tool result from AlphainO, in the shape the agent loop hands to the
 * model.
 *
 * MCP answers with `content` blocks (text, or base64 images) and an `isError`
 * flag. The loop wants a string or an object it can serialize, or a
 * `ToolImagesResult` when pixels are involved. AlphainO answers its tools with
 * one text block holding JSON, which is parsed back so the loop sends it
 * compactly.
 */
import type { ToolImagesResult } from '@beaver/agent-llm/agentLoop';
import type { McpCallResult, McpContentPart } from './client';

/** The largest image, as base64 characters, passed on to the model; a larger one is left out and the text says so. */
const MAX_IMAGE_BASE64_CHARS = 700 * 1024;

export interface ConvertOptions {
    /** Whether the model reads images. When it does not, images are left out and named in the text. */
    readsImages?: boolean;
    /** Overrides `MAX_IMAGE_BASE64_CHARS`. */
    maxImageBase64Chars?: number;
}

function isText(part: McpContentPart): part is McpContentPart & { text: string } {
    return part.type === 'text' && typeof part.text === 'string';
}

function isImage(part: McpContentPart): part is McpContentPart & { data: string; mimeType: string } {
    return (
        part.type === 'image'
        && typeof part.data === 'string'
        && part.data !== ''
        && typeof part.mimeType === 'string'
        && part.mimeType.startsWith('image/')
    );
}

/** A size in KB, or MB from 1 MB. An image over the limit is rounded up, so it never reads as no more than the limit. */
function formatSize(chars: number, round: (value: number) => number): string {
    const megabytes = chars / (1024 * 1024);
    return megabytes >= 1 ? `${(round(megabytes * 10) / 10).toFixed(1)} MB` : `${round(chars / 1024)} KB`;
}

/** The value a text block holds when it is a JSON object or array, otherwise undefined. */
function parseJsonObject(text: string): object | undefined {
    const trimmed = text.trim();
    if (trimmed[0] !== '{' && trimmed[0] !== '[') return undefined;
    try {
        const value: unknown = JSON.parse(trimmed);
        return typeof value === 'object' && value !== null ? value : undefined;
    } catch {
        // Not JSON after all, or JSON cut short: the model reads it as text.
        return undefined;
    }
}

/**
 * Why a tool said it failed (a result with `isError`), in one line for the
 * model. AlphainO sends a tool's own `{ error, … }` as JSON text: the sentence
 * comes first, passed through `rewrite`, and any other field it gave (such as
 * `did_you_mean`, the notes it may have meant) follows as JSON, untouched.
 */
export function callErrorMessage(result: McpCallResult, rewrite: (text: string) => string = (text) => text): string {
    const text = result.content.filter(isText).map((part) => part.text).join('\n\n').trim();
    const parsed = parseJsonObject(text);
    if (parsed && !Array.isArray(parsed)) {
        const { error, ...rest } = parsed as Record<string, unknown>;
        if (typeof error === 'string' && error.trim()) {
            const extra = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : '';
            return `${rewrite(error.trim())}${extra}`;
        }
    }
    return text ? rewrite(text) : 'The tool reported an error without saying why.';
}

/**
 * What the dispatcher returns for a finished tool call.
 *
 * - `isError`: `{ error }`, the line `callErrorMessage` gives (the dispatcher
 *   reports these as failed calls instead).
 * - With images the model can read: a `ToolImagesResult` with the text and the
 *   images small enough to send.
 * - Otherwise the text: the parsed value when it is a JSON object or array,
 *   else the string.
 *
 * Whatever is left out (an image over the size limit or for a model that
 * cannot read it, a block of a kind this client cannot show) is named in the
 * text, so the model does not take a partial result for the whole.
 */
export function convertCallResult(result: McpCallResult, options: ConvertOptions = {}): unknown {
    const limit = options.maxImageBase64Chars ?? MAX_IMAGE_BASE64_CHARS;
    const readsImages = options.readsImages !== false;
    const text = result.content.filter(isText).map((part) => part.text).join('\n\n');

    if (result.isError) return { error: callErrorMessage(result) };

    const imageParts = result.content.filter((part) => part.type === 'image');
    const images: ToolImagesResult['images'] = [];
    const notes: string[] = [];
    imageParts.forEach((part, index) => {
        const position = `Image ${index + 1} of ${imageParts.length}`;
        if (!isImage(part)) {
            notes.push(`[${position} was left out: it has no image data this client can read.]`);
        } else if (!readsImages) {
            notes.push(`[${position} was left out: the chosen model does not read images.]`);
        } else if (part.data.length > limit) {
            const size = formatSize(part.data.length, Math.ceil);
            notes.push(`[${position} was left out: ${size} is over the ${formatSize(limit, Math.round)} limit for images sent to the model.]`);
        } else {
            images.push({ mimeType: part.mimeType, base64: part.data, label: `image ${index + 1}` });
        }
    });
    const kinds = new Set(result.content.map((part) => part.type).filter((type) => type !== 'text' && type !== 'image'));
    if (kinds.size > 0) notes.push(`[Content of type ${[...kinds].join(', ')} was left out: this client shows only text and images.]`);

    const described = [text, ...notes].filter(Boolean).join('\n\n');
    if (images.length > 0) {
        return { kind: 'tool-images', ...(described ? { text: described } : {}), images } satisfies ToolImagesResult;
    }
    if (notes.length === 0) {
        const parsed = parseJsonObject(text);
        // Pictures reach the model only as image blocks, which pass the
        // checks above: JSON shaped like the loop's own image result stays text.
        if (parsed !== undefined && (parsed as { kind?: unknown }).kind !== 'tool-images') return parsed;
    }
    return described || 'The tool returned no content.';
}
