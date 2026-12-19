/**
 * OS notifications for the things that stop and wait for you.
 *
 * Never exercised in this fork, which matters twice over: the gate decides
 * whether a notification fires at all — and firing one while the panel is
 * already on screen is pure noise — and the text is one of the few places the
 * plugin speaks its own name outside its own window.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const prefs: Record<string, unknown> = {};
vi.mock('../../../src/utils/prefs', () => ({
    getPref: (key: string) => prefs[key],
    setPref: (key: string, value: unknown) => { prefs[key] = value; },
    clearPref: (key: string) => { delete prefs[key]; },
}));
vi.mock('@beaver/agent-core/platform/logger', () => ({ logger: vi.fn() }));

const shown: Array<{ title: string; body: string; name: string; id: string; listener: any }> = [];

beforeEach(() => {
    for (const key of Object.keys(prefs)) delete prefs[key];
    shown.length = 0;
    vi.resetModules();
    vi.useRealTimers();

    (globalThis as any).Components = {
        classes: {
            '@mozilla.org/alerts-service;1': {
                getService: () => ({
                    showAlert: (alert: any, listener: unknown) => {
                        shown.push({ title: alert.title, body: alert.text, name: alert.name, id: alert.id, listener });
                    },
                    closeAlert: () => {},
                }),
            },
            '@mozilla.org/alert-notification;1': {
                // Like the engine's, the id is a hash of the name.
                createInstance: () => ({
                    init(name: string, _icon: string, title: string, text: string) {
                        Object.assign(this, { name, title, text, id: `${name.length}0042` });
                    },
                }),
            },
        },
        interfaces: { nsIAlertsService: {}, nsIAlertNotification: {}, nsIWindowsAlertsService: {} },
    };
    (Zotero as any).isWin = false;
    // Zotero in the background: the case a notification exists for.
    (Zotero as any).getMainWindow = () => ({ document: { hasFocus: () => false } });
    (Zotero as any).getMainWindows = () => [];
});

async function load() {
    return await import('../../../src/services/systemNotifications');
}

describe('the gate', () => {
    it('stays quiet when the preference is off', async () => {
        const { notifyRunComplete } = await load();
        notifyRunComplete();
        expect(shown).toHaveLength(0);
    });

    it('notifies when the preference is on and Zotero is not showing the panel', async () => {
        // Run-complete has its own switch, separate from the approval one.
        prefs['enableResponseCompleteNotifications'] = true;
        const { notifyRunComplete } = await load();
        notifyRunComplete();
        expect(shown).toHaveLength(1);
    });
});

describe('what it says', () => {
    it('speaks the plugin\'s own name, not the one it was forked from', async () => {
        // This text appears in the OS notification centre, outside anywhere the
        // rest of the renaming reaches.
        prefs['enableResponseCompleteNotifications'] = true;
        const { notifyRunComplete } = await load();
        notifyRunComplete();
        expect(shown[0].title).toContain('AlphainZ');
        expect(`${shown[0].title} ${shown[0].body}`).not.toContain('Beaver');
    });

    it('replaces rather than stacks, by using one name', async () => {
        prefs['enableResponseCompleteNotifications'] = true;
        const { notifyRunComplete } = await load();
        notifyRunComplete();
        notifyRunComplete();
        expect(shown).toHaveLength(2);
        expect(shown[0].name).toBe(shown[1].name);
    });
});

/**
 * The reason the user never saw one.
 *
 * The notification hung off the `run_complete` event, which only a run
 * orchestrated by a server emits. A run orchestrated locally — every run in
 * this fork — ends at `done` instead, so the code path was live, the
 * preference was on, and nothing ever fired.
 */
describe('a run that only reaches done', () => {
    it('notifies once per run, whichever signal arrives', async () => {
        prefs['enableResponseCompleteNotifications'] = true;
        const { notifyRunComplete } = await load();

        // The server path: run_complete, then done, for the same run.
        notifyRunComplete('run-1');
        notifyRunComplete('run-1');
        expect(shown).toHaveLength(1);

        // The next run is a different run.
        notifyRunComplete('run-2');
        expect(shown).toHaveLength(2);
    });

    it('still notifies a caller that has no run id', async () => {
        prefs['enableResponseCompleteNotifications'] = true;
        const { notifyRunComplete } = await load();
        notifyRunComplete();
        notifyRunComplete();
        expect(shown).toHaveLength(2);
    });
});

/**
 * Clicking a notification on Windows.
 *
 * Windows hands the click to the engine's notification server, which starts
 * the browser the engine was built for and waits ten seconds on a pipe for it.
 * Zotero has no such program: left alone, the click reaches Zotero ten seconds
 * late and without the right to come to the front, so nothing seems to happen.
 */
describe('clicking a notification', () => {
    /** kernel32 with one call, WaitNamedPipeW, answering from `pipes`. */
    function fakeCtypes(pipes: Set<string>, calls: string[]) {
        const type = (name: string) => Object.assign((value: unknown) => value, { ptr: `${name}*` });
        return {
            open: () => ({
                declare: (name: string) => (pipe: string, timeout: number) => {
                    calls.push(`${name}(${pipe}, ${timeout})`);
                    return pipes.has(pipe) ? 1 : 0;
                },
                close: () => calls.push('close'),
            }),
            winapi_abi: 'winapi',
            int32_t: type('int'),
            uint32_t: type('DWORD'),
            char16_t: type('char16_t'),
        };
    }

    async function setUp(options: { windows: boolean }) {
        vi.useFakeTimers();
        const pipes = new Set<string>();
        const calls: string[] = [];
        const importESModule = vi.fn((url: string) => url.includes('AppConstants')
            ? { AppConstants: { MOZ_APP_NAME: 'firefox' } }
            : { ctypes: fakeCtypes(pipes, calls) });
        (globalThis as any).ChromeUtils = { importESModule };
        const handleWindowsTag = vi.fn(async () => ({ tagWasHandled: true }));
        (globalThis as any).Components.classes['@mozilla.org/system-alerts-service;1'] = {
            getService: () => ({ handleWindowsTag }),
        };
        (Zotero as any).isWin = options.windows;
        const focus = vi.fn();
        const dispatchEvent = vi.fn();
        (Zotero as any).getMainWindow = () => ({
            document: { hasFocus: () => false },
            focus,
            CustomEvent: class { constructor(public type: string, public init: unknown) {} },
            __alphainzEventBus: { dispatchEvent },
        });
        prefs['enableResponseCompleteNotifications'] = true;
        const module = await load();
        return { ...module, pipes, calls, importESModule, handleWindowsTag, focus, dispatchEvent };
    }

    /** The pipe the server opens once our notification is clicked. */
    const pipeFor = (id: string) => `\\\\.\\pipe\\firefox${id}`;

    it('on Windows, answers the server as soon as its pipe opens, so the click arrives at once', async () => {
        const { notifyRunComplete, pipes, calls, handleWindowsTag } = await setUp({ windows: true });
        notifyRunComplete();
        const { id } = shown[0];

        await vi.advanceTimersByTimeAsync(1000);
        expect(handleWindowsTag).not.toHaveBeenCalled();
        expect(calls.at(-1)).toBe(`WaitNamedPipeW(${pipeFor(id)}, 1)`);

        pipes.add(pipeFor(id));
        await vi.advanceTimersByTimeAsync(250);
        expect(handleWindowsTag).toHaveBeenCalledTimes(1);
        expect(handleWindowsTag).toHaveBeenCalledWith(id);

        // One answer per click, then the watch is over.
        const seen = calls.length;
        await vi.advanceTimersByTimeAsync(2000);
        expect(calls.slice(seen)).toEqual([]);
        expect(calls.at(-1)).toBe('close');
    });

    it('a click focuses Zotero and opens the panel, and ends the watch', async () => {
        const { notifyRunComplete, calls, focus, dispatchEvent } = await setUp({ windows: true });
        notifyRunComplete();
        shown[0].listener.observe(null, 'alertclickcallback');
        expect(focus).toHaveBeenCalledTimes(1);
        expect(dispatchEvent).toHaveBeenCalledTimes(1);
        expect(calls).toEqual(['close']);
        await vi.advanceTimersByTimeAsync(2000);
        expect(calls).toEqual(['close']);
    });

    it('stops looking once the notification is gone', async () => {
        const { notifyRunComplete, calls } = await setUp({ windows: true });
        notifyRunComplete();
        await vi.advanceTimersByTimeAsync(500);
        shown[0].listener.observe(null, 'alertfinished');
        const seen = calls.length;
        await vi.advanceTimersByTimeAsync(2000);
        expect(calls.slice(seen)).toEqual([]);
        expect(calls.at(-1)).toBe('close');
    });

    it('a newer notification under the same name takes over the watch', async () => {
        const { notifyRunComplete, calls } = await setUp({ windows: true });
        notifyRunComplete();
        notifyRunComplete();
        expect(calls).toEqual(['close']);
        await vi.advanceTimersByTimeAsync(250);
        expect(calls.filter((call) => call.startsWith('WaitNamedPipeW'))).toHaveLength(1);
    });

    it('a disabled or updated plugin stops looking', async () => {
        const { notifyRunComplete, calls } = await setUp({ windows: true });
        notifyRunComplete();
        // Shutdown drops the plugin's shared store; an update brings a new one.
        (Zotero as any).__alphainzJotaiStore = undefined;
        await vi.advanceTimersByTimeAsync(250);
        expect(calls).toEqual(['close']);
    });

    it('on other systems, only focuses the window', async () => {
        const { notifyRunComplete, importESModule, focus, dispatchEvent } = await setUp({ windows: false });
        notifyRunComplete();
        shown[0].listener.observe(null, 'alertclickcallback');
        expect(importESModule).not.toHaveBeenCalled();
        expect(focus).toHaveBeenCalledTimes(1);
        expect(dispatchEvent).toHaveBeenCalledTimes(1);
    });
});
