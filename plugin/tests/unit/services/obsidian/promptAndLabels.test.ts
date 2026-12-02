/**
 * What the model is told about the Obsidian notes, and how their calls read
 * in the chat, in English and in Chinese.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const language = vi.hoisted(() => ({ value: 'en' as string }));
vi.mock('../../../../src/utils/prefs', () => ({
    getPref: vi.fn((key: string) => (key === 'uiLanguage' ? language.value : undefined)),
    setPref: vi.fn(),
    clearPref: vi.fn(),
}));

import { buildSystemPrompt } from '../../../../src/services/llm/systemPrompt';
import { getToolCallLabel } from '@beaver/agent-core/run-state/toolLabels';
import { toolBaseLabel } from '@beaver/agent-core/run-state/toolCallRequest';
import { setTranslator as setCoreTranslator } from '@beaver/agent-core/i18n/translate';
import { t } from '../../../../src/utils/i18n';

setCoreTranslator(t);

afterEach(() => {
    language.value = 'en';
});

const call = (tool_name: string, args: Record<string, unknown> = {}) =>
    ({ part_kind: 'tool-call', tool_name, tool_call_id: `call-${tool_name}`, args }) as any;

describe('the system prompt', () => {
    it('describes the obsidian_ tools when they are offered', () => {
        const prompt = buildSystemPrompt({ obsidianVault: 'available' });
        expect(prompt).toContain("## The user's Obsidian notes");
        expect(prompt).toContain('the tools whose names start with `obsidian_`');
        expect(prompt).toContain('Never make up a note or a link.');
        expect(prompt).not.toContain('out of reach');
        // Comments are by the user, AlphainO or Claude, and only the user's are credited to the user.
        expect(prompt).toContain('Each comment names who wrote it, the user, AlphainO or Claude: credit the user only with their own.');
        expect(prompt).not.toContain('the comments the user left');
        // "This" is what is open in Zotero unless the user names Obsidian.
        expect(prompt).toContain('"This", "here" and "what I selected" mean what is open in Zotero');
        expect(prompt).toContain('`obsidian_get_active_note` is the note open in Obsidian');
    });

    it('says the notes are out of reach when AlphainO does not answer', () => {
        const prompt = buildSystemPrompt({ obsidianVault: 'unavailable' });
        expect(prompt).toContain('they are out of reach right now');
        // The likeliest cause when Obsidian is visibly open.
        expect(prompt).toContain("or AlphainO uses another port than the one set in AlphainZ's Settings → Advanced");
        expect(prompt).not.toContain('`obsidian_`');
    });

    it('is the same as before when the notes are off', () => {
        const before = buildSystemPrompt({});
        expect(buildSystemPrompt({ obsidianVault: 'off' })).toBe(before);
        expect(before).not.toContain('Obsidian');
    });
});

describe('the labels of calls on the Obsidian notes', () => {
    it('say Obsidian, and leave the library’s own tools alone', () => {
        expect(toolBaseLabel('obsidian_read_note')).toBe('Reading an Obsidian note');
        expect(toolBaseLabel('obsidian_list_tags')).toBe('List Obsidian tags');
        expect(toolBaseLabel('obsidian_something_new')).toBe('Using Obsidian notes');
        expect(toolBaseLabel('list_tags')).not.toContain('Obsidian');
        expect(toolBaseLabel('read_document')).toBe('Reading');
    });

    it('add what was searched for, or which note', () => {
        expect(getToolCallLabel(call('obsidian_search_vault_fulltext', { query: 'fern spores' }), 'completed')).toBe(
            'Searching Obsidian notes: "fern spores"',
        );
        expect(getToolCallLabel(call('obsidian_note_search_by_topic', { topic_query: 'spore dispersal' }), 'completed')).toBe(
            'Obsidian note search: "spore dispersal"',
        );
        expect(getToolCallLabel(call('obsidian_note_search_by_metadata', { tag: 'reading', folder: 'Papers' }), 'completed')).toBe(
            'Obsidian note search: "reading · Papers"',
        );
        expect(getToolCallLabel(call('obsidian_read_note', { note_id: 'Projects/Ferns', heading: 'Spores' }), 'completed')).toBe(
            'Reading an Obsidian note: Ferns, #Spores',
        );
        expect(getToolCallLabel(call('obsidian_read_note', { note_id: 'Projects/Ferns.md', start_line: 3, end_line: 9 }), 'completed')).toBe(
            'Reading an Obsidian note: Ferns, lines 3–9',
        );
        // Reading on from a line, as AlphainO suggests for a long note: no dangling dash.
        expect(getToolCallLabel(call('obsidian_read_note', { note_id: 'Projects/Ferns', start_line: 120 }), 'completed')).toBe(
            'Reading an Obsidian note: Ferns, from line 120',
        );
        // Line numbers sent as digits in a string, and a heading given in the link.
        expect(getToolCallLabel(call('obsidian_read_note', { note_id: 'Ferns', start_line: '3', end_line: '9' }), 'completed')).toBe(
            'Reading an Obsidian note: Ferns, lines 3–9',
        );
        expect(getToolCallLabel(call('obsidian_read_note', { note_id: '[[Plan#Risks]]' }), 'completed')).toBe('Reading an Obsidian note: Plan, #Risks');
        // With a line given, AlphainO reads by lines whatever the heading, and the label says so.
        expect(getToolCallLabel(call('obsidian_read_note', { note_id: '[[Plan#Risks]]', start_line: 812 }), 'completed')).toBe(
            'Reading an Obsidian note: Plan, from line 812',
        );
        expect(getToolCallLabel(call('obsidian_read_note', { note_id: 'Plan', end_line: 9 }), 'completed')).toBe('Reading an Obsidian note: Plan, lines 1–9');
        expect(getToolCallLabel(call('obsidian_search_in_note', { note_id: '[[Projects/Ferns|F]]', query: 'spore' }), 'completed')).toBe(
            'Searching in an Obsidian note: "spore" in Ferns',
        );
        expect(getToolCallLabel(call('obsidian_get_note_metadata', { note_ids: ['A/B', 'C', 'D'] }), 'completed')).toBe('Obsidian note details: B +2');
        expect(getToolCallLabel(call('obsidian_get_note_metadata', { note_ids: ['A/B'] }), 'completed')).toBe('Obsidian note details: B');
        expect(getToolCallLabel(call('obsidian_get_comments', { note_id: 'Daily/2026-11-27' }), 'completed')).toBe(
            'Reading Obsidian comments: 2026-11-27',
        );
        expect(getToolCallLabel(call('obsidian_find_comments', { text_contains: 'todo' }), 'completed')).toBe('Finding Obsidian comments: "todo"');
        expect(getToolCallLabel(call('obsidian_list_notes', { folder: 'Papers' }), 'completed')).toBe('List Obsidian notes: "Papers"');
        expect(getToolCallLabel(call('obsidian_get_active_note'), 'completed')).toBe('Looking at the note open in Obsidian');
        expect(getToolCallLabel(call('obsidian_read_note', { note_id: '' }), 'in_progress' as any)).toBe('Reading an Obsidian note');
    });

    it('read in Chinese with the Chinese interface', () => {
        language.value = 'zh-CN';
        // The same verbs as the library's own steps (阅读笔记, 读取注释, 查找注释…).
        expect(toolBaseLabel('obsidian_read_note')).toBe('阅读 Obsidian 笔记');
        expect(toolBaseLabel('obsidian_get_comments')).toBe('读取 Obsidian 评论');
        expect(toolBaseLabel('obsidian_find_comments')).toBe('查找 Obsidian 评论');
        expect(toolBaseLabel('obsidian_get_active_note')).toBe('查看 Obsidian 中打开的笔记');
        expect(getToolCallLabel(call('obsidian_search_vault_fulltext', { query: '孢子' }), 'completed')).toBe('正在搜索 Obsidian 笔记：“孢子”');
        expect(getToolCallLabel(call('obsidian_read_note', { note_id: '项目/蕨类', start_line: 3, end_line: 9 }), 'completed')).toBe(
            '阅读 Obsidian 笔记：蕨类，第 3–9 行',
        );
        expect(getToolCallLabel(call('obsidian_read_note', { note_id: '项目/蕨类', start_line: 120 }), 'completed')).toBe(
            '阅读 Obsidian 笔记：蕨类，第 120 行起',
        );
        expect(getToolCallLabel(call('obsidian_search_in_note', { note_id: '项目/蕨类', query: '孢子' }), 'completed')).toBe(
            '在 Obsidian 笔记中搜索：蕨类里的“孢子”',
        );
        expect(getToolCallLabel(call('obsidian_search_in_note', { note_id: 'Projects/Ferns', query: 'spore' }), 'completed')).toBe(
            '在 Obsidian 笔记中搜索：Ferns 里的“spore”',
        );
    });
});
