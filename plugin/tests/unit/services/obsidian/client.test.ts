/**
 * The client for AlphainO's MCP server, against a stand-in that keeps
 * AlphainO's rules (its `src/mcp/server.ts`): only requests addressed to this
 * computer, and none that look like a browser's (Zotero's User-Agent starts
 * with `Mozilla/`) unless they carry `AlphainO-Allowed-Request`.
 */
import * as http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
    AlphainOClient,
    AlphainOError,
    DEFAULT_ALPHAINO_PORT,
    notAlphainOMessage,
    unavailableMessage,
    validPort,
} from '../../../../src/services/obsidian/client';

type Answer = { status?: number; body?: unknown; raw?: string; hang?: boolean };

interface StandIn {
    port: number;
    requests: Array<{ headers: http.IncomingHttpHeaders; body: any }>;
    close(): Promise<void>;
}

const open: StandIn[] = [];

/** One JSON-RPC message per POST to /alphaino/mcp, after AlphainO's checks. */
async function standIn(answer: (message: any) => Answer = (message) => ({ body: { jsonrpc: '2.0', id: message.id, result: {} } })): Promise<StandIn> {
    const requests: StandIn['requests'] = [];
    const server = http.createServer((request, response) => {
        let raw = '';
        request.setEncoding('utf8');
        request.on('data', (chunk) => (raw += chunk));
        request.on('end', () => {
            const send = (status: number, body: unknown) => {
                response.writeHead(status, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify(body));
            };
            const port = (server.address() as { port: number }).port;
            const host = String(request.headers.host ?? '').toLowerCase();
            if (![`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host)) {
                return send(403, { error: 'This server answers only requests addressed to this computer.' });
            }
            const browserLike = request.headers.origin !== undefined || /^mozilla\//i.test(String(request.headers['user-agent'] ?? ''));
            if (browserLike && request.headers['alphaino-allowed-request'] === undefined) {
                return send(403, { error: 'Requests from web pages are not accepted.' });
            }
            if ((request.url ?? '').split('?')[0] !== '/alphaino/mcp') return send(404, { error: 'Not found. The MCP endpoint is /alphaino/mcp.' });
            const message = JSON.parse(raw);
            requests.push({ headers: request.headers, body: message });
            const reply = answer(message);
            if (reply.hang) return;
            response.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' });
            response.end(reply.raw ?? JSON.stringify(reply.body));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    const handle: StandIn = {
        port,
        requests,
        close: () =>
            new Promise<void>((resolve) => {
                server.closeAllConnections?.();
                server.close(() => resolve());
            }),
    };
    open.push(handle);
    return handle;
}

/** `fetch` as Zotero sends it: a browser's User-Agent. */
const zoteroFetch = (url: string, init: any) =>
    fetch(url, {
        ...init,
        headers: { ...init.headers, 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:128.0) Gecko/20100101 Firefox/128.0 Zotero/7.1' },
    });

/** A port nothing listens on: one the system handed out and took back. */
async function closedPort(): Promise<number> {
    const server = http.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return port;
}

const TOOLS = [
    { name: 'search_vault_fulltext', description: 'Find notes by words.', annotations: { readOnlyHint: true } },
    { name: 'add_comment', description: 'Comment.', annotations: { readOnlyHint: false } },
];

afterEach(async () => {
    await Promise.all(open.splice(0).map((server) => server.close()));
});

describe('AlphainOClient', () => {
    it('lists the tools, with the header that lets a request from Zotero through', async () => {
        const server = await standIn((message) => ({ body: { jsonrpc: '2.0', id: message.id, result: { tools: TOOLS } } }));
        const client = new AlphainOClient({ port: server.port, fetchImpl: zoteroFetch });

        const tools = await client.listTools();

        expect(tools.map((tool) => tool.name)).toEqual(['search_vault_fulltext', 'add_comment']);
        expect(server.requests[0].body).toMatchObject({ jsonrpc: '2.0', method: 'tools/list' });
        expect(server.requests[0].headers['alphaino-allowed-request']).toBe('1');
        expect(server.requests[0].headers.host).toBe(`127.0.0.1:${server.port}`);
    });

    it('is refused without that header, which the stand-in checks as AlphainO does', async () => {
        const server = await standIn();
        const withoutHeader = (url: string, init: any) => {
            const { 'AlphainO-Allowed-Request': _dropped, ...headers } = init.headers;
            return zoteroFetch(url, { ...init, headers });
        };
        const client = new AlphainOClient({ port: server.port, fetchImpl: withoutHeader });

        // AlphainO refuses only requests unlike the client's, so a refusal reads as another program, with what it said.
        await expect(client.listTools()).rejects.toMatchObject({
            kind: 'not-alphaino',
            message: `${notAlphainOMessage(server.port)} The program on port ${server.port} answered HTTP 403: Requests from web pages are not accepted.`,
        });
    });

    it('runs a tool and hands back its content', async () => {
        const server = await standIn((message) => ({
            body: { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: '{"results":[]}' }], isError: false } },
        }));
        const client = new AlphainOClient({ port: server.port, fetchImpl: zoteroFetch });

        const result = await client.callTool('search_vault_fulltext', { query: 'ferns' });

        expect(result).toEqual({ content: [{ type: 'text', text: '{"results":[]}' }] });
        expect(server.requests[0].body).toMatchObject({ method: 'tools/call', params: { name: 'search_vault_fulltext', arguments: { query: 'ferns' } } });
    });

    it('hands back a tool\'s own failure as a result, and rejects with an error the server reports in its words', async () => {
        const server = await standIn((message) =>
            message.params?.name === 'nope'
                ? { body: { jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'Unknown tool: nope' } } }
                : { body: { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: '{"error":"No note found."}' }], isError: true } } });
        const client = new AlphainOClient({ port: server.port, fetchImpl: zoteroFetch });

        expect(await client.callTool('read_note')).toEqual({ content: [{ type: 'text', text: '{"error":"No note found."}' }], isError: true });
        await expect(client.callTool('nope')).rejects.toMatchObject({ kind: 'failed', message: 'Unknown tool: nope' });
    });

    it('says nothing answers on the port, naming it, when nothing listens there', async () => {
        const port = await closedPort();
        const client = new AlphainOClient({ port });

        await expect(client.listTools()).rejects.toMatchObject({ kind: 'unavailable', message: unavailableMessage(port) });
        await expect(client.callTool('read_note')).rejects.toMatchObject({ kind: 'unavailable', message: unavailableMessage(port) });
        expect(unavailableMessage(port)).toContain(`port ${port}`);
        expect(unavailableMessage(port)).toContain('AlphainO uses another port');
    });

    it('says another program has the port when the answer is a 404, which AlphainO never gives', async () => {
        const server = await standIn();
        const elsewhere = (url: string, init: any) => zoteroFetch(url.replace('/alphaino/mcp', '/other'), init);
        const client = new AlphainOClient({ port: server.port, fetchImpl: elsewhere });

        await expect(client.listTools()).rejects.toMatchObject({ kind: 'not-alphaino', message: notAlphainOMessage(server.port) });
    });

    it('does not follow a redirect off this port', async () => {
        const target = await standIn((message) => ({ body: { jsonrpc: '2.0', id: message.id, result: { tools: TOOLS } } }));
        const redirecting = http.createServer((_request, response) => {
            response.writeHead(307, { Location: `http://127.0.0.1:${target.port}/alphaino/mcp` });
            response.end();
        });
        await new Promise<void>((resolve) => redirecting.listen(0, '127.0.0.1', () => resolve()));
        const port = (redirecting.address() as { port: number }).port;
        try {
            const client = new AlphainOClient({ port, fetchImpl: zoteroFetch });
            await expect(client.listTools()).rejects.toMatchObject({ kind: 'not-alphaino' });
            await expect(client.callTool('read_note', { note_id: 'secret words' })).rejects.toMatchObject({ kind: 'not-alphaino' });
            expect(target.requests).toHaveLength(0);
        } finally {
            redirecting.closeAllConnections?.();
            await new Promise<void>((resolve) => redirecting.close(() => resolve()));
        }
    });

    it('reads a redirect a browser engine does not follow (status 0) the same way', async () => {
        const opaque = async () => ({ status: 0, type: 'opaqueredirect', text: async () => '' });
        await expect(new AlphainOClient({ port: 23129, fetchImpl: opaque }).listTools()).rejects.toMatchObject({ kind: 'not-alphaino' });
    });

    it('gives up on a server that does not answer, and says how long it waited', async () => {
        const server = await standIn(() => ({ hang: true }));
        const client = new AlphainOClient({ port: server.port, fetchImpl: zoteroFetch, probeTimeoutMs: 150, timeoutMs: 200 });

        await expect(client.listTools()).rejects.toMatchObject({ kind: 'timeout', message: 'AlphainO did not answer within 150 ms.' });
        await expect(client.callTool('read_note')).rejects.toMatchObject({ kind: 'timeout', message: 'AlphainO did not answer within 200 ms.' });
    });

    it('rejects a call the user stopped, before and during the request', async () => {
        const server = await standIn(() => ({ hang: true }));
        const client = new AlphainOClient({ port: server.port, fetchImpl: zoteroFetch });

        const stopped = new AbortController();
        stopped.abort();
        await expect(client.callTool('read_note', {}, stopped.signal)).rejects.toMatchObject({ name: 'AbortError' });

        const stopping = new AbortController();
        const call = client.callTool('read_note', {}, stopping.signal);
        setTimeout(() => stopping.abort(), 50);
        await expect(call).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('ends a request in flight when disposed', async () => {
        const server = await standIn(() => ({ hang: true }));
        const client = new AlphainOClient({ port: server.port, fetchImpl: zoteroFetch });

        const call = client.callTool('read_note');
        setTimeout(() => client.dispose(), 50);
        await expect(call).rejects.toMatchObject({ name: 'AbortError' });
        await expect(client.listTools()).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('takes an answer that is not a JSON-RPC reply to its request for another program, which AlphainO never gives', async () => {
        const notJson = await standIn(() => ({ raw: 'hello' }));
        await expect(new AlphainOClient({ port: notJson.port, fetchImpl: zoteroFetch }).listTools()).rejects.toMatchObject({
            kind: 'not-alphaino',
        });
        const wrongId = await standIn(() => ({ body: { jsonrpc: '2.0', id: 999, result: {} } }));
        await expect(new AlphainOClient({ port: wrongId.port, fetchImpl: zoteroFetch }).listTools()).rejects.toMatchObject({
            kind: 'not-alphaino',
            message: notAlphainOMessage(wrongId.port),
        });
        const otherJson = await standIn(() => ({ body: { ok: true } }));
        await expect(new AlphainOClient({ port: otherJson.port, fetchImpl: zoteroFetch }).listTools()).rejects.toMatchObject({
            kind: 'not-alphaino',
        });
    });

    it('takes an HTTP error for another program, saying what it said, except a request over AlphainO\'s size limit', async () => {
        const serverError = await standIn(() => ({ status: 500, body: { error: 'boom' } }));
        await expect(new AlphainOClient({ port: serverError.port, fetchImpl: zoteroFetch }).listTools()).rejects.toMatchObject({
            kind: 'not-alphaino',
            message: `${notAlphainOMessage(serverError.port)} The program on port ${serverError.port} answered HTTP 500: boom.`,
        });
        // AlphainO itself answers 413 to a request over its size limit. A JSON-RPC error body gives its message,
        // not the raw JSON, and one already ending with a stop gets no second one.
        const tooLarge = await standIn(() => ({ status: 413, body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'The request is too large.' } } }));
        await expect(new AlphainOClient({ port: tooLarge.port, fetchImpl: zoteroFetch }).listTools()).rejects.toMatchObject({
            kind: 'failed',
            message: `The program on port ${tooLarge.port} answered HTTP 413: The request is too large.`,
        });
        const empty = await standIn(() => ({ status: 502, raw: '' }));
        await expect(new AlphainOClient({ port: empty.port, fetchImpl: zoteroFetch }).listTools()).rejects.toMatchObject({
            kind: 'not-alphaino',
            message: `${notAlphainOMessage(empty.port)} The program on port ${empty.port} answered HTTP 502.`,
        });
    });

    it('takes only real ports, and asks the default one otherwise', () => {
        expect(validPort('23130')).toBe(23130);
        expect(validPort(' 23130 ')).toBe(23130);
        expect(validPort(8080)).toBe(8080);
        for (const bad of ['', 'abc', '0', '65536', '12.5', '-1', null, undefined, 3.5]) expect(validPort(bad)).toBeNull();
        expect(new AlphainOClient({ port: 70000 }).port).toBe(DEFAULT_ALPHAINO_PORT);
        expect(new AlphainOClient().url).toBe('http://127.0.0.1:23129/alphaino/mcp');
    });
});
