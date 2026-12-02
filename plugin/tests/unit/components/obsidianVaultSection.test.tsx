// @vitest-environment jsdom

/**
 * Settings → Advanced → Obsidian notes: the switch, AlphainO's port and the
 * Check button, used the way a person would, in English and in Chinese.
 */
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const prefs = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../../src/utils/prefs', () => ({
    getPref: vi.fn((key: string) => prefs.get(key)),
    setPref: vi.fn((key: string, value: unknown) => {
        prefs.set(key, value);
    }),
    clearPref: vi.fn((key: string) => {
        prefs.delete(key);
    }),
}));
vi.mock('@beaver/agent-core/platform/logger', () => ({ logger: vi.fn() }));

import ObsidianVaultSection from '../../../react/components/preferences/ObsidianVaultSection';
import type { ObsidianConnectionCheck } from '../../../src/services/obsidian';
import { setTranslator } from '@beaver/agent-ui/i18n';
import { t } from '../../../src/utils/i18n';

setTranslator(t);

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mount(check: (port?: number) => Promise<ObsidianConnectionCheck>) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root!.render(<ObsidianVaultSection check={check as any} />);
    });
    return container;
}

const checkbox = (el: HTMLElement) => el.querySelector('input[type="checkbox"]') as HTMLInputElement;
const portInput = (el: HTMLElement) => el.querySelector('input[type="text"]') as HTMLInputElement | null;
const checkButton = (el: HTMLElement) =>
    [...el.querySelectorAll('button')].find((button) => /^(Check|检查)$/.test(button.textContent?.trim() ?? '')) as HTMLButtonElement | undefined;
/** The Connection row's status: the last live region (the port row's note comes before it). */
const status = (el: HTMLElement) => {
    const regions = el.querySelectorAll('[role="status"]');
    return regions[regions.length - 1]?.textContent ?? '';
};
/** The port row's note, a live region too, so its warning is announced. */
const portNote = (el: HTMLElement) => el.querySelector('[role="status"]')?.textContent ?? '';

/** Types into a React-controlled input. */
async function type(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

async function click(element: HTMLElement) {
    await act(async () => {
        element.click();
    });
}

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    prefs.clear();
});
afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
});

describe('ObsidianVaultSection', () => {
    it('is on by default, on the default port, not yet checked', async () => {
        const el = await mount(vi.fn());
        expect(el.textContent).toContain('Obsidian Notes (AlphainO)');
        // Where the switch is, told apart from AlphainZ's own MCP Server switch on the same page.
        expect(el.textContent).toContain('To connect, open Obsidian’s settings, go to AlphainO, and under “Claude (MCP)” turn on “Enable MCP Server”.');
        expect(el.textContent).toContain('not AlphainZ’s own MCP Server switch above');
        // Where what the chat reads goes.
        expect(el.textContent).toContain('what it reads is sent to your chat model like the rest of the conversation');
        expect(checkbox(el).checked).toBe(true);
        expect(portInput(el)!.value).toBe('');
        expect(portInput(el)!.placeholder).toBe('23129');
        expect(portInput(el)!.getAttribute('aria-invalid')).toBe('false');
        expect(status(el)).toBe('Not checked yet.');
        // Its spoken name holds the word it shows.
        expect(checkButton(el)!.getAttribute('aria-label')).toBe('Check the connection to AlphainO');
    });

    it('checks the connection and says what it found', async () => {
        let answer!: (result: ObsidianConnectionCheck) => void;
        const check = vi.fn(() => new Promise<ObsidianConnectionCheck>((resolve) => (answer = resolve)));
        const el = await mount(check);

        await click(checkButton(el)!);
        expect(status(el)).toBe('Checking…');
        expect(checkButton(el)!.disabled).toBe(true);
        expect(check).toHaveBeenCalledWith(23129);

        await act(async () => answer({ ok: true, offered: 13, total: 19 }));
        expect(status(el)).toBe('Connected: the chat can use 13 of AlphainO’s tools, all of which only read.');
        expect(checkButton(el)!.disabled).toBe(false);
    });

    it('says why the connection failed', async () => {
        const cases: Array<[ObsidianConnectionCheck, string]> = [
            [
                { ok: false, kind: 'unavailable', message: 'x' },
                'Not reachable: nothing answers on port 23129. Obsidian may be closed, “Enable MCP Server” may be off in AlphainO’s settings, or AlphainO may use another port.',
            ],
            [{ ok: false, kind: 'timeout', message: 'x' }, 'Obsidian did not answer in time.'],
            [{ ok: false, kind: 'not-alphaino', message: 'x' }, 'Another program answers on this port, not AlphainO. Check the port number.'],
            // The technical reason is not quoted: it is in English and goes to the debug output.
            [
                { ok: false, kind: 'failed', message: 'The program on port 23129 answered HTTP 500: boom.' },
                'The check did not work: the answer on port 23129 was not what AlphainZ expects. Check the port, and update AlphainO and AlphainZ if either is old.',
            ],
            [{ ok: true, offered: 0, total: 3 }, 'Connected, but none of AlphainO’s tools can be used by this version of AlphainZ.'],
            [{ ok: true, offered: 1, total: 3 }, 'Connected: the chat can use 1 of AlphainO’s tools, which only reads.'],
        ];
        for (const [result, said] of cases) {
            const el = await mount(vi.fn(async () => result));
            await click(checkButton(el)!);
            expect(status(el)).toBe(said);
            act(() => root?.unmount());
            container?.remove();
        }
    });

    it('shows only the latest check, not one that finished after the port changed', async () => {
        const answers: Array<(result: ObsidianConnectionCheck) => void> = [];
        const check = vi.fn(() => new Promise<ObsidianConnectionCheck>((resolve) => answers.push(resolve)));
        const el = await mount(check);

        // A check on the old port, still out when the port changes and a new check starts.
        await click(checkButton(el)!);
        await type(portInput(el)!, '23130');
        expect(status(el)).toBe('Not checked yet.');
        expect(checkButton(el)!.disabled).toBe(false);
        await click(checkButton(el)!);
        expect(check).toHaveBeenCalledTimes(2);
        expect(check).toHaveBeenLastCalledWith(23130);

        await act(async () => answers[1]({ ok: true, offered: 3, total: 3 }));
        expect(status(el)).toBe('Connected: the chat can use 3 of AlphainO’s tools, all of which only read.');
        // The old check comes back last, and is not shown.
        await act(async () => answers[0]({ ok: false, kind: 'unavailable', message: 'x' }));
        expect(status(el)).toBe('Connected: the chat can use 3 of AlphainO’s tools, all of which only read.');
    });

    it('does not show a check that finished after the switch was turned off and on', async () => {
        let answer!: (result: ObsidianConnectionCheck) => void;
        const el = await mount(vi.fn(() => new Promise<ObsidianConnectionCheck>((resolve) => (answer = resolve))));
        await click(checkButton(el)!);
        await click(checkbox(el));
        await click(checkbox(el));
        await act(async () => answer({ ok: true, offered: 2, total: 2 }));
        expect(status(el)).toBe('Not checked yet.');
    });

    it('stores a port that is typed, and checks that one', async () => {
        const check = vi.fn(async () => ({ ok: true, offered: 2, total: 2 }) as ObsidianConnectionCheck);
        const el = await mount(check);

        await type(portInput(el)!, '23130');
        expect(prefs.get('obsidianVaultPort')).toBe(23130);
        await click(checkButton(el)!);
        expect(check).toHaveBeenCalledWith(23130);
    });

    it('falls back to the default for something that is not a port, and says so', async () => {
        prefs.set('obsidianVaultPort', 23130);
        const check = vi.fn(async () => ({ ok: true, offered: 2, total: 2 }) as ObsidianConnectionCheck);
        const el = await mount(check);
        expect(portInput(el)!.value).toBe('23130');

        await type(portInput(el)!, '99999');
        expect(prefs.get('obsidianVaultPort')).toBe(23129);
        expect(portNote(el)).toBe('That is not a port number, so the default port, 23129, is used.');
        expect(portInput(el)!.getAttribute('aria-invalid')).toBe('true');
        await click(checkButton(el)!);
        expect(check).toHaveBeenCalledWith(23129);

        await type(portInput(el)!, '');
        expect(prefs.get('obsidianVaultPort')).toBe(23129);
        expect(el.textContent).not.toContain('not a port number');
        expect(portInput(el)!.getAttribute('aria-invalid')).toBe('false');
    });

    it('turns off, hiding the port and the check, and back on', async () => {
        const el = await mount(vi.fn());

        await click(checkbox(el));
        expect(prefs.get('obsidianVaultEnabled')).toBe(false);
        expect(portInput(el)).toBeNull();
        expect(checkButton(el)).toBeUndefined();

        await click(checkbox(el));
        expect(prefs.get('obsidianVaultEnabled')).toBe(true);
        expect(portInput(el)).not.toBeNull();
    });

    it('starts off when it was turned off before', async () => {
        prefs.set('obsidianVaultEnabled', false);
        const el = await mount(vi.fn());
        expect(checkbox(el).checked).toBe(false);
        expect(portInput(el)).toBeNull();
    });

    it('reads in Chinese with the Chinese interface', async () => {
        prefs.set('uiLanguage', 'zh-CN');
        const el = await mount(vi.fn(async () => ({ ok: true, offered: 13, total: 19 }) as ObsidianConnectionCheck));

        expect(el.textContent).toContain('Obsidian 笔记（AlphainO）');
        expect(el.textContent).toContain('使用 Obsidian 笔记');
        expect(el.textContent).toContain('AlphainO 端口');
        expect(el.textContent).toContain('连接方法：打开 Obsidian 的设置，进入 AlphainO，在“Claude（MCP）”下打开“启用 MCP 服务器”。');
        expect(el.textContent).toContain('读到的内容会和对话的其他内容一样发给你的对话模型。');
        expect(checkButton(el)!.getAttribute('aria-label')).toBe('检查与 AlphainO 的连接');
        expect(status(el)).toBe('还没检查。');
        await click(checkButton(el)!);
        expect(status(el)).toBe('已连上：对话可以用 AlphainO 的 13 个只读工具。');
    });
});
