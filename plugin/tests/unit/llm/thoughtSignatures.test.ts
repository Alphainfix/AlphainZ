/**
 * Gemini's thought signatures: every tool call it makes carries one in
 * `extra_content`, and the next request of the same turn is refused unless
 * the call comes back with it ("Function call is missing a thought_signature").
 * Of parallel calls only the first carries one; each goes back as it came.
 */
import { describe, expect, it } from 'vitest';

import { runAgentLoop } from '@beaver/agent-llm/agentLoop';
import { toOpenAIMessages, toResponsesInput } from '@beaver/agent-llm/openAICompatible';
import { parseSseStream, type StreamEvent } from '@beaver/agent-llm/sse';
import type { ChatMessage, ChatProvider, ToolSchema } from '@beaver/agent-llm/types';

const SIGNATURE = { google: { thought_signature: 'EmkKZwFpFH0TGZDc' } };

function readerOf(chunks: string[]): ReadableStreamDefaultReader<Uint8Array> {
    const encoder = new TextEncoder();
    let i = 0;
    return {
        async read() {
            if (i >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: encoder.encode(chunks[i++]) };
        },
    } as unknown as ReadableStreamDefaultReader<Uint8Array>;
}

/** The two frames Gemini's OpenAI-compatible endpoint streams for a turn of two calls. */
const GEMINI_FRAMES = [
    `data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant', tool_calls: [
        { extra_content: SIGNATURE, function: { arguments: '{"query":"pollen"}', name: 'search_library' }, id: 'call_1', type: 'function' },
        { function: { arguments: '{"key":"ZMX4B3KZ"}', name: 'get_metadata' }, id: 'call_2', type: 'function' },
    ] }, index: 0 }] })}\n\n`,
    // A turn that called tools ends with "stop" on this endpoint.
    `data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant' }, finish_reason: 'stop', index: 0 }] })}\n\n`,
    'data: [DONE]\n\n',
];

/**
 * The same turn as Gemini 3.8 Flash and 4 Carbon stream it: each call whole, in
 * a frame of its own, with an id and no index.
 */
const GEMINI_FRAMES_ONE_PER_CHUNK = [
    `data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant', tool_calls: [
        { extra_content: SIGNATURE, function: { arguments: '{"attachment_id":"u-NBCMLALZ"}', name: 'read_document' }, id: 'call_18393044720876069279', type: 'function' },
    ] }, index: 0 }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant', tool_calls: [
        { function: { arguments: '{"item_id":"u-XRTV6QR6"}', name: 'get_metadata' }, id: 'call_18393044720876071702', type: 'function' },
    ] }, index: 0 }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant' }, finish_reason: 'stop', index: 0 }] })}\n\n`,
    'data: [DONE]\n\n',
];

describe('parallel calls streamed one per chunk without an index', () => {
    it('stay two calls, each with its own name, arguments and signature', async () => {
        const events: StreamEvent[] = [];
        await parseSseStream(readerOf(GEMINI_FRAMES_ONE_PER_CHUNK), 'openai', (e) => events.push(e));
        const done = events.find((e) => e.type === 'done') as Extract<StreamEvent, { type: 'done' }>;
        expect(done.stopReason).toBe('tool_calls');
        expect(done.toolCalls).toEqual([
            {
                index: 0,
                id: 'call_18393044720876069279',
                name: 'read_document',
                argumentsJson: '{"attachment_id":"u-NBCMLALZ"}',
                extraContent: SIGNATURE,
            },
            {
                index: 1,
                id: 'call_18393044720876071702',
                name: 'get_metadata',
                argumentsJson: '{"item_id":"u-XRTV6QR6"}',
            },
        ]);
    });

    it('run as two tools and go back as two calls on the next request', async () => {
        const requests: ChatMessage[][] = [];
        const dispatched: Array<[string, Record<string, unknown>]> = [];
        let turn = 0;
        const provider: ChatProvider = {
            label: 'Gemini',
            model: 'gemini-4-carbon',
            wireFormat: 'openai',
            async stream(request, onEvent) {
                requests.push(request.messages.map((m) => ({ ...m })));
                if (turn++ === 0) {
                    await parseSseStream(readerOf(GEMINI_FRAMES_ONE_PER_CHUNK), 'openai', onEvent);
                    return;
                }
                onEvent({ type: 'text', text: 'Read both.' });
                onEvent({ type: 'done', stopReason: 'end_turn', toolCalls: [] });
            },
        };
        const tools: ToolSchema[] = ['read_document', 'get_metadata'].map((name) => ({
            name,
            description: name,
            parameters: { type: 'object', properties: {}, required: [] },
        }));
        const result = await runAgentLoop([{ role: 'user', content: 'q' }], {
            provider,
            tools,
            dispatch: async (name, args) => {
                dispatched.push([name, args]);
                return { ok: true };
            },
        });
        expect(result.error).toBeUndefined();
        expect(dispatched).toEqual([
            ['read_document', { attachment_id: 'u-NBCMLALZ' }],
            ['get_metadata', { item_id: 'u-XRTV6QR6' }],
        ]);
        const wire = toOpenAIMessages(requests[1]);
        const calls = wire.find((m) => m.role === 'assistant')!.tool_calls!;
        expect(calls.map((c) => [c.function.name, c.function.arguments])).toEqual([
            ['read_document', '{"attachment_id":"u-NBCMLALZ"}'],
            ['get_metadata', '{"item_id":"u-XRTV6QR6"}'],
        ]);
        expect(calls[0].extra_content).toEqual(SIGNATURE);
        expect(calls[1]).not.toHaveProperty('extra_content');
        expect(wire.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual([
            'call_18393044720876069279',
            'call_18393044720876071702',
        ]);
    });
});

describe('thought signatures', () => {
    it('are kept on the call that carried one, and only there', async () => {
        const events: StreamEvent[] = [];
        await parseSseStream(readerOf(GEMINI_FRAMES), 'openai', (e) => events.push(e));
        const done = events.find((e) => e.type === 'done') as Extract<StreamEvent, { type: 'done' }>;
        expect(done.stopReason).toBe('tool_calls');
        expect(done.toolCalls.map((c) => [c.name, c.extraContent ?? null])).toEqual([
            ['search_library', SIGNATURE],
            ['get_metadata', null],
        ]);
    });

    it('go back on the wire exactly as they came', () => {
        const wire = toOpenAIMessages([
            { role: 'user', content: 'q' },
            {
                role: 'assistant',
                content: '',
                toolCalls: [
                    { id: 'call_1', name: 'search_library', argumentsJson: '{"query":"pollen"}', extraContent: SIGNATURE },
                    { id: 'call_2', name: 'get_metadata', argumentsJson: '{"key":"ZMX4B3KZ"}' },
                ],
            },
            { role: 'tool', toolCallId: 'call_1', name: 'search_library', content: '[]' },
            { role: 'tool', toolCallId: 'call_2', name: 'get_metadata', content: '{}' },
        ] as ChatMessage[]);
        const calls = wire[1].tool_calls!;
        expect(calls[0].extra_content).toEqual(SIGNATURE);
        expect(calls[1]).not.toHaveProperty('extra_content');
    });

    it('reach the next request of the run', async () => {
        const requests: ChatMessage[][] = [];
        let turn = 0;
        const provider: ChatProvider = {
            label: 'Gemini',
            model: 'gemini-3.8-flash',
            wireFormat: 'openai',
            async stream(request, onEvent) {
                requests.push(request.messages.map((m) => ({ ...m })));
                if (turn++ === 0) {
                    await parseSseStream(readerOf(GEMINI_FRAMES), 'openai', onEvent);
                    return;
                }
                onEvent({ type: 'text', text: 'Found it.' });
                onEvent({ type: 'done', stopReason: 'end_turn', toolCalls: [] });
            },
        };
        const tools: ToolSchema[] = ['search_library', 'get_metadata'].map((name) => ({
            name,
            description: name,
            parameters: { type: 'object', properties: {}, required: [] },
        }));
        await runAgentLoop([{ role: 'user', content: 'q' }], {
            provider,
            tools,
            dispatch: async () => ({ ok: true }),
        });
        const assistant = requests[1].find((m) => m.role === 'assistant') as Extract<ChatMessage, { role: 'assistant' }>;
        expect(assistant.toolCalls?.[0].extraContent).toEqual(SIGNATURE);
        expect(toOpenAIMessages(requests[1])[1].tool_calls?.[0].extra_content).toEqual(SIGNATURE);
    });
});

describe('arguments sent back with a call', () => {
    const history = (argumentsJson: string): ChatMessage[] => [
        { role: 'user', content: 'q' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'read_document', argumentsJson }] },
        { role: 'tool', toolCallId: 'call_1', name: 'read_document', content: '{"error":"not valid JSON"}' },
    ] as ChatMessage[];
    const chatArgs = (argumentsJson: string) =>
        toOpenAIMessages(history(argumentsJson)).find((m) => m.role === 'assistant')!.tool_calls![0].function.arguments;
    const responsesArgs = (argumentsJson: string) =>
        (toResponsesInput(history(argumentsJson)).input.find((item: any) => item.type === 'function_call') as any).arguments;

    it('are an empty object when what the model wrote does not parse', () => {
        // Gemini refuses the whole next request over them ("Request contains an invalid argument").
        for (const bad of ['{"attachment_id":"u-A"}{"item_id":"u-B"}', '{"content":"cut off…[trimmed]', '[1,2]', 'null']) {
            expect(chatArgs(bad)).toBe('{}');
            expect(responsesArgs(bad)).toBe('{}');
        }
    });

    it('are an empty object for a call that streamed none', () => {
        expect(chatArgs('')).toBe('{}');
        expect(responsesArgs('')).toBe('{}');
    });

    it('are the model\'s own text when they parse, without the whitespace around it', () => {
        const spaced = ' { "attachment_id" : "u-A" } ';
        expect(chatArgs(spaced)).toBe('{ "attachment_id" : "u-A" }');
        expect(responsesArgs(spaced)).toBe('{ "attachment_id" : "u-A" }');
    });
});
