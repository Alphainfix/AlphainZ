/**
 * Every tool the chat can offer the model has a name of its own in the list of
 * steps, in English and in Chinese, rather than the fallback "Calling function"
 * (the summary line would show the raw tool name).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const language = vi.hoisted(() => ({ value: 'en' as string }));
vi.mock('../../../src/utils/prefs', () => ({
    getPref: vi.fn((key: string) => (key === 'uiLanguage' ? language.value : undefined)),
    setPref: vi.fn(),
    clearPref: vi.fn(),
}));

import { TOOL_SPECS } from '../../../src/services/llm/toolSchemas';
import {
    ASK_USER_QUESTION_TOOL,
    FIGURE_TOOL_SCHEMA,
    FULLTEXT_TOOL_SCHEMA,
    LITERATURE_GRAPH_TOOLS,
    RETURN_SUGGESTIONS_TOOL,
    WRITE_TOOL_SCHEMAS,
} from '../../../src/services/llm/writeTools';
import { TOOL_BASE_LABELS, toolBaseLabel } from '@beaver/agent-core/run-state/toolCallRequest';
import { setTranslator as setCoreTranslator } from '@beaver/agent-core/i18n/translate';
import { t } from '../../../src/utils/i18n';

setCoreTranslator(t);

afterEach(() => {
    language.value = 'en';
});

/**
 * The tools a run offers, as `executeLocalRun` assembles them. The web search
 * tool is declared beside the run, which this test does not load, so it is
 * named here.
 */
const OFFERED = [
    ...TOOL_SPECS.map((spec) => spec.name),
    'search_web_literature',
    ASK_USER_QUESTION_TOOL.name,
    RETURN_SUGGESTIONS_TOOL.name,
    ...LITERATURE_GRAPH_TOOLS.map((tool) => tool.name),
    FULLTEXT_TOOL_SCHEMA.name,
    FIGURE_TOOL_SCHEMA.name,
    ...WRITE_TOOL_SCHEMAS.map((tool) => tool.name),
];

describe('step labels for the tools the chat offers', () => {
    it.each(OFFERED)('%s has a label of its own', (name) => {
        expect(Object.prototype.hasOwnProperty.call(TOOL_BASE_LABELS, name)).toBe(true);
    });

    it.each(OFFERED)('%s has a Chinese label', (name) => {
        language.value = 'zh-CN';
        const label = toolBaseLabel(name);
        expect(label).toBeTruthy();
        expect(label).not.toBe(TOOL_BASE_LABELS[name]);
    });

    it('names the image tool', () => {
        expect(toolBaseLabel('view_attachment_image')).toBe('Viewing an image');
        language.value = 'zh-CN';
        expect(toolBaseLabel('view_attachment_image')).toBe('查看图片');
    });
});
