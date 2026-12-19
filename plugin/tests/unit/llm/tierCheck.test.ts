/**
 * A Check asks the endpoint which thinking settings a model takes, and whether
 * it reads a picture at each, the way a run would send them.
 *
 * - A made-up setting goes first: an endpoint that takes even that ignores the
 *   setting, and the ticks are left alone.
 * - Each tier goes once, with the picture and one tool, on the wire the
 *   model's runs use; a refusal is asked again without the picture, to tell a
 *   refused picture from a refused setting.
 * - A refused key stops the check; a busy or rate-limited answer leaves that
 *   tier's tick as it was.
 * - A finished check turns into ticks, a figures flag and the tiers blind to
 *   pictures, in a draft or, for a card saved meanwhile, in the settings.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const prefs: Record<string, unknown> = {};
vi.mock('../../../src/utils/prefs', () => ({
    getPref: (key: string) => prefs[key],
    setPref: (key: string, value: unknown) => { prefs[key] = value; },
    clearPref: (key: string) => { delete prefs[key]; },
}));
vi.mock('@beaver/agent-core/platform/logger', () => ({ logger: vi.fn() }));

import {
    MADE_UP_TIER,
    TIER_CHECK_STEPS,
    checkThinkingTiers,
    describeTierCheck,
    outcomeOfTierCheck,
    storeTierCheck,
    type TierCheckResult,
    type TierCheckTarget,
} from '@beaver/agent-llm/tierCheck';
import { PROBE_CODE } from '@beaver/agent-llm/visionProbe';
import { THINKING_TIERS, type ThinkingTier } from '@beaver/agent-llm/thinkingTiers';
import { customProviderId, readCustomEndpoints } from '@beaver/agent-llm/customEndpoints';
import { readProviderOverrides } from '@beaver/agent-llm/providerOverrides';
import { modelBlindTiers, modelThinkingTiers } from '@beaver/agent-llm/modelTuning';
import { resetProbedVision, type FetchLike } from '@beaver/agent-llm/openAICompatible';

type Reply =
    | { text: string; finish?: 'stop' | 'length' }
    | { status: number; body?: string; retryAfter?: string };

interface Call {
    url: string;
    init: any;
    body: any;
    /** The thinking setting sent, read from either wire. */
    effort?: string;
    picture: boolean;
}

/** An endpoint that answers each request as `reply` decides, streaming on either wire. */
function endpoint(reply: (call: Call) => Reply) {
    const calls: Call[] = [];
    const fetchImpl = (async (url: string, init: any) => {
        const body = JSON.parse(init.body);
        const responses = url.endsWith('/responses');
        const call: Call = {
            url,
            init,
            body,
            effort: responses ? body.reasoning?.effort : body.reasoning_effort,
            picture: JSON.stringify(responses ? body.input : body.messages).includes('data:image/png;base64'),
        };
        calls.push(call);
        const answer = reply(call);
        if ('status' in answer) {
            return {
                ok: false,
                status: answer.status,
                statusText: 'Error',
                headers: { get: (name: string) => (name.toLowerCase() === 'retry-after' ? answer.retryAfter ?? null : null) },
                text: async () => answer.body ?? JSON.stringify({ error: { message: `refused (${answer.status})` } }),
            };
        }
        const lines = responses
            ? [
                `data: ${JSON.stringify({ type: 'response.output_text.delta', output_index: 0, delta: answer.text })}\n\n`,
                answer.finish === 'length'
                    ? `data: ${JSON.stringify({ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } })}\n\n`
                    : `data: ${JSON.stringify({ type: 'response.completed', response: {} })}\n\n`,
            ]
            : [
                ...(answer.text ? [`data: ${JSON.stringify({ choices: [{ delta: { content: answer.text }, finish_reason: null }] })}\n\n`] : []),
                `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: answer.finish ?? 'stop' }] })}\n\n`,
                'data: [DONE]\n\n',
            ];
        const encoder = new TextEncoder();
        let i = 0;
        return {
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: { get: () => null },
            text: async () => '',
            body: {
                getReader: () => ({
                    async read() {
                        if (i >= lines.length) return { done: true, value: undefined };
                        return { done: false, value: encoder.encode(lines[i++]) };
                    },
                    releaseLock() {},
                    async cancel() {},
                }),
            },
        };
    }) as unknown as FetchLike;
    return { fetchImpl, calls };
}

const SEES: Reply = { text: PROBE_CODE };
const BLIND: Reply = { text: 'I cannot see any image.' };
const REFUSED: Reply = { status: 400, body: JSON.stringify({ error: { message: 'unsupported reasoning_effort' } }) };

const GATEWAY: TierCheckTarget = { baseUrl: 'https://gw.example/v1', apiKey: 'k', label: 'Gateway', model: 'm1' };

/** A finished check, from each tier's answer; tiers not named were refused. */
function checked(answers: Partial<Record<ThinkingTier, 'sees' | 'blind' | 'taken' | 'refused' | 'unknown'>>): TierCheckResult {
    return {
        checkedAt: 0,
        tiers: THINKING_TIERS.map((tier) => {
            const answer = answers[tier] ?? 'refused';
            if (answer === 'sees') return { tier, answer: 'taken', sees: true };
            if (answer === 'blind') return { tier, answer: 'taken', sees: false };
            return { tier, answer };
        }),
    };
}

beforeEach(() => {
    for (const key of Object.keys(prefs)) delete prefs[key];
    resetProbedVision();
});

describe('checkThinkingTiers', () => {
    it('asks a made-up setting first, then every tier once, each with the picture and one unused tool', async () => {
        const { fetchImpl, calls } = endpoint((call) => (call.effort === MADE_UP_TIER ? REFUSED : SEES));
        const progress: Array<[number, number]> = [];
        const result = await checkThinkingTiers(GATEWAY, fetchImpl, { onProgress: (done, total) => progress.push([done, total]) });

        expect(calls.map((call) => call.effort)).toEqual([MADE_UP_TIER, ...THINKING_TIERS]);
        expect(calls[0].picture).toBe(false);
        expect(calls.slice(1).every((call) => call.picture)).toBe(true);
        expect(calls[0].url).toBe('https://gw.example/v1/chat/completions');
        for (const call of calls) {
            expect(call.body.tools.map((tool: any) => tool.function?.name ?? tool.name)).toEqual(['look_up_weather']);
            expect(call.body.max_tokens).toBe(2048);
        }
        expect(result.tiers.every((entry) => entry.answer === 'taken' && entry.sees === true)).toBe(true);
        expect(progress.at(-1)).toEqual([TIER_CHECK_STEPS, TIER_CHECK_STEPS]);
        expect(outcomeOfTierCheck(result, [])).toEqual({ efforts: [...THINKING_TIERS], blindTiers: [], supportsVision: true });
        expect(describeTierCheck(result)).toBe('Takes Off · Minimal · Low · Medium · High · Extra high · Max. Reads figures.');
    });

    it('sends the setting the way a run does on the Responses wire', async () => {
        const takes = new Set(['low', 'medium', 'high']);
        const { fetchImpl, calls } = endpoint((call) => (call.effort && takes.has(call.effort) ? SEES : REFUSED));
        const result = await checkThinkingTiers(
            { presetId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'k', model: 'gpt-6-luna' },
            fetchImpl,
        );
        expect(calls[0].url).toBe('https://api.openai.com/v1/responses');
        expect(calls[0].body.reasoning).toEqual(expect.objectContaining({ effort: MADE_UP_TIER }));
        expect(calls.some((call) => call.effort === 'medium' && call.picture)).toBe(true);
        expect(outcomeOfTierCheck(result, [])).toEqual({ efforts: ['low', 'medium', 'high'], blindTiers: [], supportsVision: true });
    });

    it('carries the header a preset\'s runs carry', async () => {
        const { fetchImpl, calls } = endpoint((call) => (call.effort === MADE_UP_TIER ? REFUSED : SEES));
        await checkThinkingTiers(
            { presetId: 'opencode-go', baseUrl: 'https://opencode.ai/inference/go/openai/v1', apiKey: 'k', model: 'deepseek-v4.1-flash' },
            fetchImpl,
        );
        expect(String(calls[0].init.headers['x-opencode-session'] ?? '')).not.toBe('');
    });

    it('leaves the ticks alone when the endpoint takes even a made-up setting', async () => {
        const { fetchImpl, calls } = endpoint(() => SEES);
        const result = await checkThinkingTiers(GATEWAY, fetchImpl);
        expect(result.ignoresSetting).toBe(true);
        // The made-up setting, then one request without any.
        expect(calls.map((call) => call.effort)).toEqual([MADE_UP_TIER, undefined]);
        expect(result.plain).toEqual({ answer: 'taken', sees: true });
        expect(outcomeOfTierCheck(result, ['low'])).toEqual({ supportsVision: true });
        expect(describeTierCheck(result)).toContain('takes even a thinking setting that does not exist');
    });

    it('tells a picture refused at one tier from a setting refused there', async () => {
        const { fetchImpl, calls } = endpoint((call) => {
            if (call.effort === MADE_UP_TIER) return REFUSED;
            if (call.effort === 'none') return call.picture ? REFUSED : { text: 'OK' };
            return SEES;
        });
        const result = await checkThinkingTiers(GATEWAY, fetchImpl);
        expect(calls.filter((call) => call.effort === 'none').map((call) => call.picture)).toEqual([true, false]);
        expect(result.tiers[0]).toEqual({ tier: 'none', answer: 'taken', sees: false });
        const outcome = outcomeOfTierCheck(result, []);
        expect(outcome.blindTiers).toEqual(['none']);
        expect(outcome.efforts).not.toContain('none');
        expect(outcome.supportsVision).toBe(true);
        expect(describeTierCheck(result)).toContain('Reads figures, except at Off (left unticked).');
    });

    it('marks a model blind at every tier as not reading figures, with every taken tier ticked', async () => {
        const { fetchImpl } = endpoint((call) => (call.effort === MADE_UP_TIER ? REFUSED : BLIND));
        const result = await checkThinkingTiers(GATEWAY, fetchImpl);
        expect(outcomeOfTierCheck(result, [])).toEqual({ efforts: [...THINKING_TIERS], blindTiers: [], supportsVision: false });
        expect(describeTierCheck(result)).toContain('Does not read figures.');
    });

    it('keeps a tier\'s tick as it was when a rate limit leaves it unanswered, after one more try', async () => {
        const { fetchImpl, calls } = endpoint((call) => {
            if (call.effort === MADE_UP_TIER) return REFUSED;
            if (call.effort === 'high') return { status: 429, retryAfter: '0' };
            return SEES;
        });
        const result = await checkThinkingTiers(GATEWAY, fetchImpl);
        expect(calls.filter((call) => call.effort === 'high')).toHaveLength(2);
        expect(result.tiers.find((entry) => entry.tier === 'high')).toEqual({ tier: 'high', answer: 'unknown' });
        expect(outcomeOfTierCheck(result, ['high']).efforts).toContain('high');
        expect(outcomeOfTierCheck(result, []).efforts).not.toContain('high');
        expect(describeTierCheck(result)).toContain('No answer for High');
    });

    it('does not take an answer cut off before the number as blind', async () => {
        const { fetchImpl } = endpoint((call) => {
            if (call.effort === MADE_UP_TIER) return REFUSED;
            if (call.effort === 'max') return { text: 'Let me look at the', finish: 'length' };
            return SEES;
        });
        const result = await checkThinkingTiers(GATEWAY, fetchImpl);
        expect(result.tiers.find((entry) => entry.tier === 'max')).toEqual({ tier: 'max', answer: 'taken' });
        const outcome = outcomeOfTierCheck(result, []);
        expect(outcome.efforts).toContain('max');
        expect(outcome.blindTiers).toEqual([]);
    });

    it('stops at a refused key and leaves everything as it was', async () => {
        const { fetchImpl, calls } = endpoint(() => ({ status: 401 }));
        const result = await checkThinkingTiers(GATEWAY, fetchImpl);
        expect(calls).toHaveLength(1);
        expect(result.stopped).toEqual(expect.any(String));
        expect(outcomeOfTierCheck(result, ['low'])).toEqual({});
        expect(describeTierCheck(result)).toMatch(/^Check stopped: /);
    });

    it('takes a model that refuses every setting, but answers without one, as taking none', async () => {
        const { fetchImpl } = endpoint((call) => (call.effort === undefined ? SEES : REFUSED));
        const result = await checkThinkingTiers(GATEWAY, fetchImpl);
        expect(result.plain).toEqual({ answer: 'taken', sees: true });
        expect(outcomeOfTierCheck(result, ['low', 'high'])).toEqual({ efforts: [], blindTiers: [], supportsVision: true });
        expect(describeTierCheck(result)).toContain('Every thinking setting was refused, so none is sent.');
    });

    it('changes nothing when even a request without a setting is refused', async () => {
        const { fetchImpl } = endpoint(() => REFUSED);
        const result = await checkThinkingTiers(GATEWAY, fetchImpl);
        expect(result.plain).toEqual({ answer: 'refused' });
        expect(outcomeOfTierCheck(result, ['low'])).toEqual({});
    });

    it('can be stopped part way', async () => {
        const controller = new AbortController();
        const { fetchImpl, calls } = endpoint((call) => {
            if (calls.length === 3) controller.abort();
            return call.effort === MADE_UP_TIER ? REFUSED : SEES;
        });
        const result = await checkThinkingTiers(GATEWAY, fetchImpl, { signal: controller.signal });
        expect(result.cancelled).toBe(true);
        expect(calls.length).toBeLessThanOrEqual(4);
        expect(outcomeOfTierCheck(result, ['low'])).toEqual({});
        expect(describeTierCheck(result)).toBe('Check stopped.');
    });
});

describe('outcomeOfTierCheck', () => {
    it('leaves a blind tier unticked only when another tier read the picture', () => {
        expect(outcomeOfTierCheck(checked({ none: 'blind', low: 'sees', high: 'sees' }), [])).toEqual({
            efforts: ['low', 'high'], blindTiers: ['none'], supportsVision: true,
        });
        expect(outcomeOfTierCheck(checked({ none: 'blind', low: 'blind' }), [])).toEqual({
            efforts: ['none', 'low'], blindTiers: [], supportsVision: false,
        });
    });

    it('reports only the refusals when nothing was taken', () => {
        expect(outcomeOfTierCheck(checked({ low: 'unknown' }), ['low', 'high'])).toEqual({ efforts: ['low'] });
    });
});

describe('storeTierCheck', () => {
    it('writes a hand-added model\'s ticks, blind tiers and figures flag', () => {
        prefs['customEndpoints'] = JSON.stringify([{
            id: 'ep-g', name: 'Gateway', baseUrl: 'https://gw.example/v1', apiKey: 'k', authStyle: 'bearer',
            models: [{ id: 'm1', supportsVision: false, reasoningEffort: false, efforts: [] }],
        }]);
        expect(storeTierCheck(customProviderId('ep-g'), 'm1', checked({ none: 'blind', low: 'sees', high: 'sees' }))).toBe(true);
        expect(readCustomEndpoints()[0].models[0]).toMatchObject({
            id: 'm1', supportsVision: true, reasoningEffort: true, efforts: ['low', 'high'], blindTiers: ['none'],
        });
        // What the composer's thinking menu reads.
        expect(modelThinkingTiers(customProviderId('ep-g'), 'm1')).toEqual(['low', 'high']);
        expect(modelBlindTiers(customProviderId('ep-g'), 'm1')).toEqual(['none']);
    });

    it('writes a built-in model\'s tiers into its tuning, beside the list the user keeps', () => {
        prefs['providerOverrides'] = JSON.stringify({ deepseek: { models: [{ id: 'deepseek-x' }] } });
        expect(storeTierCheck('deepseek', 'deepseek-x', checked({ none: 'blind', high: 'sees' }))).toBe(true);
        const stored = readProviderOverrides().deepseek;
        expect(stored?.tuning?.['deepseek-x']).toEqual({ efforts: ['high'], blindTiers: ['none'] });
        expect(modelBlindTiers('deepseek', 'deepseek-x')).toEqual(['none']);
        // DeepSeek's preset already says its models read figures: the list is left as it was.
        expect(stored?.models).toEqual([{ id: 'deepseek-x' }]);
    });

    it('records a figures verdict that differs from the preset\'s in the model list', () => {
        prefs['providerOverrides'] = JSON.stringify({ deepseek: { models: [{ id: 'deepseek-x' }] } });
        expect(storeTierCheck('deepseek', 'deepseek-x', checked({ high: 'blind' }))).toBe(true);
        expect(readProviderOverrides().deepseek?.models).toEqual([{ id: 'deepseek-x', supportsVision: false }]);
    });

    it('writes nothing for a model no longer listed', () => {
        prefs['providerOverrides'] = JSON.stringify({ deepseek: { models: [{ id: 'deepseek-x' }] } });
        expect(storeTierCheck('deepseek', 'deepseek-gone', checked({ high: 'sees' }))).toBe(false);
        expect(readProviderOverrides().deepseek?.tuning).toBeUndefined();
    });
});
