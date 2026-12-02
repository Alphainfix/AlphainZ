/**
 * A client for AlphainO's MCP server, which runs inside Obsidian.
 *
 * AlphainO is AlphainZ's sibling plugin for Obsidian, and it reaches the Zotero
 * library through AlphainZ's MCP server the same way this reaches the vault.
 *
 * What the server does (AlphainO's `src/mcp/server.ts`):
 * - `POST http://127.0.0.1:<port>/alphaino/mcp`, one JSON-RPC 2.0 message per
 *   request, answered in the response body. It keeps no session: `tools/list`
 *   and `tools/call` work without an `initialize` first, so this client sends
 *   no handshake.
 * - It is off until turned on in AlphainO's settings. While it is off nothing
 *   listens on the port, and a refused connection reads as "Obsidian is not
 *   open".
 * - It refuses a request that looks like a browser's (an `Origin` header, or a
 *   `User-Agent` starting with `Mozilla/`, as Zotero's does) unless it carries
 *   `AlphainO-Allowed-Request`, and any request addressed to another host than
 *   this computer. Requests here go to 127.0.0.1 with that header.
 * - A tool's own failure comes back as a result with `isError`, and an unknown
 *   tool, a method or a failure inside the server as a JSON-RPC `error`, all
 *   with HTTP 200. It answers 403, 404, 405 or 400 only to requests unlike
 *   these (another host, a web page, another path or method, an unreadable
 *   body), so such a status, or any other but 413 (a request over its size
 *   limit), means another program answers on the port.
 */

export const DEFAULT_ALPHAINO_PORT = 23129;
export const ALPHAINO_MCP_PATH = '/alphaino/mcp';

/** What a tool call reports when nothing answers on AlphainO's port. */
export function unavailableMessage(port: number): string {
    return `Nothing answers on port ${port}: Obsidian is not open, AlphainO's MCP server is turned off in its settings, or AlphainO uses another port.`;
}

/** What a tool call reports when another program answers on AlphainO's port. */
export function notAlphainOMessage(port: number): string {
    return `Port ${port} is answered by another program, not AlphainO's MCP server. The port is set in AlphainZ's Settings → Advanced.`;
}

/** A search by meaning may wait on the embedding provider; reading a note is quick. */
const DEFAULT_CALL_TIMEOUT_MS = 60_000;
/** Listing the tools must not hold up a question when Obsidian is stuck. */
const DEFAULT_PROBE_TIMEOUT_MS = 5_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface McpTool {
    name: string;
    description?: string;
    inputSchema?: {
        type?: string;
        properties?: Record<string, unknown>;
        required?: string[];
    };
    annotations?: {
        title?: string;
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
        idempotentHint?: boolean;
        openWorldHint?: boolean;
    };
}

/** One block of a tool result: `text`, or `image` (base64 `data` and its `mimeType`). */
export interface McpContentPart {
    type: string;
    text?: string;
    data?: string;
    mimeType?: string;
}

export interface McpCallResult {
    content: McpContentPart[];
    isError?: boolean;
}

type FetchLike = (url: string, init?: any) => Promise<{ status: number; type?: string; text(): Promise<string> }>;

export interface AlphainOClientOptions {
    /** AlphainO's MCP port. Default 23129. */
    port?: number;
    /** How long a tool call may take before it is given up on. Default 60 s. */
    timeoutMs?: number;
    /** How long listing the tools may take. Default 5 s. */
    probeTimeoutMs?: number;
    /** `fetch`, for tests; Zotero's own by default. */
    fetchImpl?: FetchLike;
}

/**
 * Why a request to AlphainO failed.
 * - `unavailable`: nothing answers on the port.
 * - `not-alphaino`: another program answers there: AlphainO never answers its
 *   own path with a 404, a redirect, or anything but a JSON-RPC reply to the
 *   request.
 * - `timeout`: no complete answer in time.
 * - `failed`: anything else (an HTTP error, an error from the server, an
 *   answer cut short).
 *
 * `message` is written to be shown, to the model or to the user.
 */
export type AlphainOFailure = 'unavailable' | 'not-alphaino' | 'timeout' | 'failed';

export class AlphainOError extends Error {
    constructor(readonly kind: AlphainOFailure, message: string) {
        super(message);
        this.name = 'AlphainOError';
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function abortError(signal: AbortSignal): Error {
    const reason = (signal as AbortSignal & { reason?: unknown }).reason;
    if (reason instanceof Error) return reason;
    const error = new Error('The operation was aborted.');
    error.name = 'AbortError';
    return error;
}

function describeDuration(ms: number): string {
    return ms >= 1000 ? `${Math.round(ms / 100) / 10} s` : `${ms} ms`;
}

function positive(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** A port number as typed or stored, or null when it is not one. */
export function validPort(value: unknown): number | null {
    const number = typeof value === 'number' ? value : typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : NaN;
    return Number.isInteger(number) && number > 0 && number < 65536 ? number : null;
}

/** The `result` of a tools/call answer, with anything unreadable dropped. */
function normalizeCallResult(result: unknown): McpCallResult {
    if (!isRecord(result) || !Array.isArray(result.content)) {
        return { content: [{ type: 'text', text: JSON.stringify(result) ?? 'null' }] };
    }
    const content = result.content.filter(
        (part): part is McpContentPart => isRecord(part) && typeof part.type === 'string',
    );
    return { content, ...(result.isError === true ? { isError: true } : {}) };
}

/**
 * What an error body said, cut short: `{ error: "…" }`, a JSON-RPC
 * `{ error: { message } }`, or the raw text. Empty when it said nothing.
 */
function errorDetail(text: string): string {
    try {
        const body: unknown = JSON.parse(text);
        if (isRecord(body)) {
            if (typeof body.error === 'string') return body.error.trim().slice(0, 200);
            if (isRecord(body.error) && typeof body.error.message === 'string') return body.error.message.trim().slice(0, 200);
        }
    } catch {
        // Not JSON: fall through to the raw text.
    }
    return text.trim().replace(/\s+/g, ' ').slice(0, 200);
}

/** `text` ending with a full stop, unless it already ends with one. */
function asSentence(text: string): string {
    return /[.!?。！？]$/.test(text) ? text : `${text}.`;
}

/** The `result` of a decoded HTTP answer, or the reason it is not one. */
function readAnswer(status: number, text: string, id: number, port: number): unknown {
    // AlphainO answers its own path with JSON and never redirects: anything
    // else is another program on the port.
    if (status === 404 || (status >= 300 && status < 400)) throw new AlphainOError('not-alphaino', notAlphainOMessage(port));
    if (status !== 200) {
        // AlphainO gives these statuses only to requests unlike this one (see
        // the top of this file), except 413 for a request over its size limit.
        const detail = errorDetail(text);
        const answered = asSentence(`The program on port ${port} answered HTTP ${status}${detail ? `: ${detail}` : ''}`);
        if (status === 413) throw new AlphainOError('failed', answered);
        throw new AlphainOError('not-alphaino', `${notAlphainOMessage(port)} ${answered}`);
    }
    let message: unknown;
    try {
        message = JSON.parse(text);
    } catch {
        throw new AlphainOError('not-alphaino', notAlphainOMessage(port));
    }
    // AlphainO answers every request with a JSON-RPC 2.0 message carrying its id.
    if (!isRecord(message) || message.jsonrpc !== '2.0' || message.id !== id) {
        throw new AlphainOError('not-alphaino', notAlphainOMessage(port));
    }
    if (isRecord(message.error)) {
        const reported = message.error.message;
        throw new AlphainOError(
            'failed',
            typeof reported === 'string' && reported ? reported : `AlphainO reported error ${String(message.error.code)}.`,
        );
    }
    if (!('result' in message)) throw new AlphainOError('failed', "AlphainO's answer had no result.");
    return message.result;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class AlphainOClient {
    readonly port: number;
    private readonly timeoutMs: number;
    private readonly probeTimeoutMs: number;
    private readonly fetchImpl: FetchLike;
    private lastId = 0;
    /** Aborted by `dispose()`, which ends every request still in flight. */
    private readonly lifetime = new AbortController();

    constructor(options: AlphainOClientOptions = {}) {
        this.port = validPort(options.port) ?? DEFAULT_ALPHAINO_PORT;
        this.timeoutMs = positive(options.timeoutMs, DEFAULT_CALL_TIMEOUT_MS);
        this.probeTimeoutMs = positive(options.probeTimeoutMs, DEFAULT_PROBE_TIMEOUT_MS);
        // Bound to its global: in Zotero's privileged context a bare `fetch`
        // reference throws when called (see `boundFetch` in agentConfig).
        this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    }

    /** Where the server is asked. */
    get url(): string {
        return `http://127.0.0.1:${this.port}${ALPHAINO_MCP_PATH}`;
    }

    /**
     * The tools the server offers now. AlphainO leaves a tool out when its
     * settings rule it out (a search by meaning with no embedding model), so
     * the list can change.
     *
     * Rejects with an `AlphainOError` when the server cannot be reached or
     * answers badly, and with an `AbortError` when stopped.
     */
    async listTools(signal?: AbortSignal): Promise<McpTool[]> {
        const result = await this.request('tools/list', undefined, this.probeTimeoutMs, signal);
        const tools = isRecord(result) && Array.isArray(result.tools) ? result.tools : [];
        return tools.filter((tool): tool is McpTool => isRecord(tool) && typeof tool.name === 'string' && tool.name !== '');
    }

    /**
     * Runs one tool. Resolves with the tool's result, which has `isError` set
     * when the tool itself failed (a note that does not exist, say). Rejects
     * with an `AlphainOError` when AlphainO could not be asked or answered
     * badly (its `kind` tells an outage from a one-off failure), and with an
     * `AbortError` when stopped.
     */
    async callTool(name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<McpCallResult> {
        const result = await this.request('tools/call', { name, arguments: args }, this.timeoutMs, signal);
        return normalizeCallResult(result);
    }

    /** Ends the requests in flight and refuses new ones. */
    dispose(): void {
        this.lifetime.abort();
    }

    /** One JSON-RPC request; resolves with its `result`. */
    private async request(method: string, params: unknown, timeoutMs: number, signal: AbortSignal | undefined): Promise<unknown> {
        const id = ++this.lastId;
        const body = JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
        const sources = [signal, this.lifetime.signal].filter((source): source is AbortSignal => source !== undefined);
        const stopped = sources.find((source) => source.aborted);
        if (stopped) throw abortError(stopped);

        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, timeoutMs);
        const onAbort = () => controller.abort();
        for (const source of sources) source.addEventListener('abort', onAbort, { once: true });
        // Why the request ended early, if it did: a stop wins over the timer.
        const interruption = (): Error | null => {
            const by = sources.find((source) => source.aborted);
            if (by) return abortError(by);
            if (timedOut) return new AlphainOError('timeout', `AlphainO did not answer within ${describeDuration(timeoutMs)}.`);
            return null;
        };

        try {
            let response: Awaited<ReturnType<FetchLike>>;
            try {
                response = await this.fetchImpl(this.url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                        'AlphainO-Allowed-Request': '1',
                    },
                    body,
                    signal: controller.signal,
                    // Never on to another address: whatever answers here is
                    // either AlphainO, or not.
                    redirect: 'manual',
                });
            } catch {
                // fetch gives one TypeError for every network failure; on a
                // local port that is almost always nothing listening.
                throw interruption() ?? new AlphainOError('unavailable', unavailableMessage(this.port));
            }
            // A redirect not followed reads as status 0 in a browser engine.
            if (response.type === 'opaqueredirect') throw new AlphainOError('not-alphaino', notAlphainOMessage(this.port));
            let text: string;
            try {
                text = await response.text();
            } catch {
                throw interruption() ?? new AlphainOError('failed', 'The connection to Obsidian closed before the answer was complete.');
            }
            return readAnswer(response.status, text, id, this.port);
        } finally {
            clearTimeout(timer);
            for (const source of sources) source.removeEventListener('abort', onAbort);
        }
    }
}
