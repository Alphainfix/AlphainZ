/**
 * AlphainO's vault tools, as tools of the assistant's agent loop.
 *
 * `obsidianTools(client)` turns the tools AlphainO's MCP server lists into the
 * loop's `ToolSchema`s and gives a dispatcher that runs them. Every name gets
 * the prefix `obsidian_`, which keeps them apart from the library's own tools
 * (both have a `list_tags`) and lets the run's dispatcher tell whose a call is
 * (`owns`). AlphainO does the same with AlphainZ's tools, under `zotero_`.
 *
 * Only tools that only read are offered, and only ones this side knows
 * (`VAULT_READ_TOOLS`) and AlphainO marks as only reading (`readOnlyHint`):
 * writing comments and notes, and editing notes, stay with AlphainO and
 * Claude. A call is forwarded only under a name the last good listing offered,
 * whatever the model asks for.
 *
 * Obsidian being closed is not an error here: the schemas are then empty and
 * the question is answered without the notes. A call made anyway fails with
 * the reason, and while a failure is fresh AlphainO is not asked again.
 */
import type { ToolDispatcher } from '@beaver/agent-llm/agentLoop';
import { untilAborted } from '@beaver/agent-llm/sse';
import type { ToolSchema } from '@beaver/agent-llm/types';
import { logger } from '@beaver/agent-core/platform/logger';
import { AlphainOError, type AlphainOClient, type AlphainOFailure, type McpCallResult, type McpTool } from './client';
import { callErrorMessage, convertCallResult } from './result';
import { OBSIDIAN_TOOL_PREFIX } from '@beaver/agent-core/run-state/toolCallRequest';

// The prefix is the label code's, so the chat names these calls by it.
export { OBSIDIAN_TOOL_PREFIX };

/**
 * AlphainO's tools AlphainZ offers, by AlphainO's names: each only reads.
 *
 * Left out on purpose: every tool that writes; `edit_status`, which reports
 * on an edit made with `edit_note`; `search_vault_images`, whose results are
 * pictures AlphainZ cannot open, written to be embedded in an Obsidian note.
 * A tool AlphainO adds later is offered once it is named here, so a new tool
 * that writes is never offered because AlphainO forgot to mark it.
 */
export const VAULT_READ_TOOLS: ReadonlySet<string> = new Set([
    'search_vault_fulltext',
    'note_search_by_topic',
    'note_search_by_metadata',
    'read_note',
    'search_in_note',
    'get_note_metadata',
    'list_notes',
    'list_folders',
    'list_tags',
    'get_note_links',
    'get_active_note',
    'get_comments',
    'find_comments',
]);

/** Function names are limited to 64 characters of `[a-zA-Z0-9_-]`. */
const MAX_TOOL_NAME_LENGTH = 64;

/** How long a tool listing is reused before the server is asked again. */
const LISTING_TTL_MS = 60_000;

/**
 * How long a failure to reach AlphainO is remembered (a listing that failed,
 * or a call that found nothing on the port or another program there): until
 * then nobody waits for AlphainO again. A call that only took too long is not
 * one, since a search by meaning can wait on the embedding provider while
 * AlphainO answers everything else: the next call lists the tools again
 * first, under the short probe. A refused connection is instant on macOS but
 * can take a second or two on Windows, and a stuck Obsidian takes the full
 * probe time.
 */
const FAILURE_TTL_MS = 30_000;

/** Added to every description: the results name notes by a link the answer can cite. */
const CITATION_LINE =
    'These are the user\'s own notes in Obsidian, not papers in the library. Name a note by the `link` its results give (e.g. `[[Folder/Note]]`); never make up a note or a link.';

/** The part of the client the tools use, so tests can stand in for it. */
type ObsidianClient = Pick<AlphainOClient, 'listTools' | 'callTool'>;

export interface ObsidianToolsOptions {
    /** How long a tool listing is reused. Default 60 s. */
    ttlMs?: number;
    /** How long a failed listing is remembered. Default 30 s. */
    failureTtlMs?: number;
    /** Told each time a listing succeeds, with the number of tools offered. */
    onListed?: (offered: number) => void;
    /** The clock, in milliseconds. */
    now?: () => number;
}

export interface ObsidianSchemasOptions {
    /**
     * The longest to wait for a listing in progress. When it is not back in
     * time the answer is "none for now"; the listing goes on, and its outcome
     * is kept for the next question. Default: as long as the client allows.
     */
    waitMs?: number;
}

export interface ObsidianDispatcherOptions {
    /** Whether the model reads images; see `convertCallResult`. */
    readsImages?: boolean;
}

export interface ObsidianTools {
    /**
     * The tools to offer the model now, `obsidian_`-prefixed. Empty when
     * AlphainO cannot be reached (remembered for a while), when the listing is
     * not back within `waitMs`, or when `signal` stops while it is being
     * fetched. Never rejects. A listing is reused for `ttlMs`.
     */
    schemas(signal?: AbortSignal, options?: ObsidianSchemasOptions): Promise<ToolSchema[]>;
    /**
     * A dispatcher for the `obsidian_` tools. `signal` ends the request in
     * flight when the user stops the answer. A call fails (rejects with the
     * reason, so the chat shows the step as failed) when its name is not one
     * the last good listing offered, when AlphainO failed a moment ago, and
     * when the call itself fails. AlphainO is asked only in the last case.
     */
    dispatcher(signal?: AbortSignal, options?: ObsidianDispatcherOptions): ToolDispatcher;
    /** Whether `name` carries the prefix. */
    owns(name: string): boolean;
    /** Whether AlphainO answered the latest time it was asked: true, false, or null before it has been. */
    reachable(): boolean | null;
    /** Why AlphainO could not be reached the latest time it was asked, or null when it could. */
    lastFailure(): string | null;
    /** Forgets a failure and the listing's age, so the next question asks AlphainO again. */
    refresh(): void;
}

interface Listing {
    fetchedAt: number;
    schemas: ToolSchema[];
    /** The server's name for each tool offered, by the name the model sees. */
    originals: Map<string, string>;
    /** Names (as the model would see them) of the tools AlphainO marks as writing. */
    writes: Set<string>;
    /** Rewrites the server's names of the offered tools in a text to the names the model sees. */
    rewrite: (text: string) => string;
    /** How many tools AlphainO listed, offered or not. */
    listed: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whether a tool from AlphainO is one this side offers: known here, and marked by AlphainO as only reading. */
export function isUsableVaultTool(tool: McpTool): boolean {
    return VAULT_READ_TOOLS.has(tool.name) && tool.annotations?.readOnlyHint === true;
}

/** The model-facing name for a server tool: prefixed, in the allowed characters, at most 64 long, and unique. */
function modelName(original: string, used: Set<string>): string {
    const base = `${OBSIDIAN_TOOL_PREFIX}${original.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    let name = base.slice(0, MAX_TOOL_NAME_LENGTH);
    for (let n = 2; used.has(name); n += 1) {
        const suffix = `_${n}`;
        name = base.slice(0, MAX_TOOL_NAME_LENGTH - suffix.length) + suffix;
    }
    used.add(name);
    return name;
}

/**
 * A function that rewrites the server's tool names in a text to the names the
 * model sees. AlphainO's descriptions point at sibling tools ("use
 * `read_note`"), and those names do not exist here once prefixed. Only names
 * with an underscore or hyphen are rewritten: a one-word name would also match
 * ordinary prose.
 */
function referenceRewriter(names: Map<string, string>): (text: string) => string {
    const rewritable = [...names.keys()].filter((original) => /[_-]/.test(original));
    if (rewritable.length === 0) return (text) => text;
    const alternatives = rewritable
        .sort((a, b) => b.length - a.length)
        .map(escapeRegExp)
        .join('|');
    const pattern = new RegExp(`(?<![A-Za-z0-9_-])(?:${alternatives})(?![A-Za-z0-9_-])`, 'g');
    return (text) => text.replace(pattern, (match) => names.get(match) ?? match);
}

/** A copy of a JSON Schema fragment with the tool names in its `description` strings rewritten. */
function rewriteDescriptions(value: unknown, rewrite: (text: string) => string): unknown {
    if (Array.isArray(value)) return value.map((item) => rewriteDescriptions(item, rewrite));
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
        out[key] = key === 'description' && typeof field === 'string' ? rewrite(field) : rewriteDescriptions(field, rewrite);
    }
    return out;
}

function toSchema(tool: McpTool, name: string, rewrite: (text: string) => string): ToolSchema {
    const input = isRecord(tool.inputSchema) ? tool.inputSchema : {};
    const properties = isRecord(input.properties) ? (rewriteDescriptions(input.properties, rewrite) as Record<string, unknown>) : {};
    const required = (Array.isArray(input.required) ? input.required : []).filter(
        (key): key is string => typeof key === 'string' && Object.prototype.hasOwnProperty.call(properties, key),
    );
    const written = [tool.description, tool.annotations?.title].find(
        (value): value is string => typeof value === 'string' && value.trim() !== '',
    );
    const description = rewrite(written ?? tool.name).trim();
    return {
        name,
        description: `${description}\n${CITATION_LINE}`,
        parameters: { type: 'object', properties, required },
    };
}

function buildListing(tools: McpTool[], fetchedAt: number): Listing {
    const used = new Set<string>();
    const seen = new Set<string>();
    const originals = new Map<string, string>();
    const writes = new Set<string>();
    const offered: Array<{ tool: McpTool; name: string }> = [];

    for (const tool of tools) {
        if (seen.has(tool.name)) continue;
        seen.add(tool.name);
        const name = modelName(tool.name, used);
        if (!isUsableVaultTool(tool)) {
            if (tool.annotations?.readOnlyHint !== true) writes.add(name);
            continue;
        }
        originals.set(name, tool.name);
        offered.push({ tool, name });
    }

    const rewrite = referenceRewriter(new Map(offered.map(({ tool, name }) => [tool.name, name])));
    return {
        fetchedAt,
        schemas: offered.map(({ tool, name }) => toSchema(tool, name, rewrite)),
        originals,
        writes,
        rewrite,
        listed: seen.size,
    };
}

/**
 * `rewrite` for one of AlphainO's own messages, applied outside its double
 * quotes: a quoted part is what was asked for (a note's name, a folder), which
 * may happen to contain a tool's name.
 */
function outsideQuotes(rewrite: (text: string) => string): (text: string) => string {
    return (text) => text.split(/("[^"]*")/).map((part, index) => (index % 2 === 1 ? part : rewrite(part))).join('');
}

/**
 * A result with the tool names in AlphainO's own messages rewritten: the
 * `note` and `search_note` a result carries, and the `error` of an entry in
 * `items` that was not found (a found entry has a `link`, and its fields are
 * the note's own, a frontmatter property named `error` included). They point
 * at sibling tools by AlphainO's names ("call read_note again with
 * start_line"), and here those are other tools or none. The notes' own text
 * (passages, frontmatter, comments) is left as written.
 */
function rewriteMessages(value: unknown, rewrite: (text: string) => string): unknown {
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = { ...value };
    for (const key of ['note', 'search_note']) {
        if (typeof out[key] === 'string') out[key] = rewrite(out[key] as string);
    }
    if (Array.isArray(out.items)) {
        out.items = out.items.map((item) =>
            isRecord(item) && typeof item.error === 'string' && item.link === undefined ? { ...item, error: rewrite(item.error) } : item,
        );
    }
    return out;
}

/** The arguments without the empty ones: a model's `null` means "not given". */
function withoutEmpty(args: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(args ?? {}).filter(([, value]) => value !== null && value !== undefined));
}

/** `promise`, or null once `ms` has passed without it settling. */
function within<T>(promise: Promise<T | null>, ms: number | undefined): Promise<T | null> {
    if (ms === undefined || !Number.isFinite(ms)) return promise;
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), Math.max(0, ms));
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            () => {
                clearTimeout(timer);
                resolve(null);
            },
        );
    });
}

export function obsidianTools(client: ObsidianClient, options: ObsidianToolsOptions = {}): ObsidianTools {
    const ttlMs = options.ttlMs ?? LISTING_TTL_MS;
    const failureTtlMs = options.failureTtlMs ?? FAILURE_TTL_MS;
    const now = options.now ?? Date.now;

    /** The last good listing: kept when a later one fails, since it alone says which names may be forwarded. */
    let listing: Listing | null = null;
    /** When AlphainO last failed to answer (a listing, or a call that found it gone), and why; null once a listing succeeds. */
    let failedAt: number | null = null;
    let failure: string | null = null;
    let loading: Promise<Listing | null> | null = null;
    /** The last outcome written to the debug log, so a repeated one is not written again. */
    let logged = '';

    const log = (line: string) => {
        if (line === logged) return;
        logged = line;
        logger(`obsidian: ${line}`, 3);
    };

    /** Remembers that AlphainO could not be reached, so nobody waits for it again for a while. */
    const remember = (kind: AlphainOFailure | null, message: string) => {
        failedAt = now();
        failure = message;
        log(`AlphainO not reached${kind ? ` (${kind})` : ''}: ${message}`);
    };

    /** Fetches the listing once however many callers ask at the same time; null when it fails. */
    const load = (): Promise<Listing | null> => {
        if (!loading) {
            loading = (async () => {
                try {
                    const fresh = buildListing(await client.listTools(), now());
                    listing = fresh;
                    failedAt = null;
                    failure = null;
                    log(`AlphainO lists ${fresh.listed} tools; ${fresh.schemas.length} offered to the chat`);
                    try {
                        options.onListed?.(fresh.schemas.length);
                    } catch {
                        // A listener's failure is not the listing's.
                    }
                    return fresh;
                } catch (error) {
                    // Obsidian is closed or not answering: offer nothing for a while, and let a call say why.
                    remember(
                        error instanceof AlphainOError ? error.kind : null,
                        error instanceof Error && error.message ? error.message : String(error),
                    );
                    return null;
                }
            })().finally(() => {
                loading = null;
            });
        }
        return loading;
    };

    /** A failure still fresh enough that AlphainO is not asked again, or null. */
    const freshFailure = (): string | null =>
        failedAt !== null && now() - failedAt < failureTtlMs ? failure : null;

    /** A call that fails without AlphainO being asked: the step shows as failed, with the reason. */
    const refuse = (name: string, reason: string): never => {
        logger(`obsidian: ${name} not run: ${reason}`, 3);
        throw new Error(reason);
    };

    /**
     * A fresh listing, or null when AlphainO cannot be reached (or did not
     * answer within `waitMs`). Rejects only when `signal` stops.
     */
    const current = (signal?: AbortSignal, waitMs?: number): Promise<Listing | null> => {
        const time = now();
        if (failedAt !== null && time - failedAt < failureTtlMs) return Promise.resolve(null);
        if (listing && failedAt === null && time - listing.fetchedAt < ttlMs) return Promise.resolve(listing);
        return untilAborted(within(load(), waitMs), signal);
    };

    const owns = (name: string): boolean => name.startsWith(OBSIDIAN_TOOL_PREFIX);

    return {
        async schemas(signal, schemaOptions = {}) {
            try {
                return [...((await current(signal, schemaOptions.waitMs))?.schemas ?? [])];
            } catch {
                return [];
            }
        },

        dispatcher(signal, dispatchOptions = {}) {
            return async (name, args) => {
                if (!owns(name)) throw new Error(`"${name}" is not an Obsidian tool.`);
                // Refreshes a stale listing; a failed refresh keeps the last good one,
                // which alone says which names may be forwarded once AlphainO is back.
                await current(signal);
                const offered = listing;
                const original = offered?.originals.get(name);
                if (original === undefined || !offered) {
                    return refuse(
                        name,
                        offered?.writes.has(name)
                            ? `The tool "${name}" is not available here: AlphainZ only reads the Obsidian vault.`
                            : (!offered && freshFailure()) || `"${name}" is not one of the Obsidian tools AlphainZ can use.`,
                    );
                }
                // AlphainO failed a moment ago (closed, stuck, or another program on its port).
                const recent = freshFailure();
                if (recent) return refuse(name, recent);
                const messages = outsideQuotes(offered.rewrite);
                let result: McpCallResult;
                try {
                    result = await client.callTool(original, withoutEmpty(isRecord(args) ? args : {}), signal);
                } catch (error) {
                    if (!(error instanceof AlphainOError)) throw error;
                    if (error.kind === 'unavailable' || error.kind === 'not-alphaino') {
                        // Nothing on the port, or another program there: an outage, so the next calls get the reason at once.
                        remember(error.kind, error.message);
                    } else if (error.kind === 'timeout' && listing) {
                        // Slow is not gone: the next call lists the tools again first, under the short probe.
                        listing = { ...listing, fetchedAt: Number.NEGATIVE_INFINITY };
                    }
                    // A failure of this call alone is AlphainO's own words (an unknown tool, say), with its names.
                    throw new Error(error.kind === 'failed' ? messages(error.message) : error.message);
                }
                if (result.isError) throw new Error(callErrorMessage(result, messages));
                return rewriteMessages(convertCallResult(result, { readsImages: dispatchOptions.readsImages }), messages);
            };
        },

        owns,

        reachable() {
            if (failedAt !== null) return false;
            return listing ? true : null;
        },

        lastFailure() {
            return failedAt !== null ? failure : null;
        },

        refresh() {
            failedAt = null;
            if (listing) listing = { ...listing, fetchedAt: Number.NEGATIVE_INFINITY };
        },
    };
}
