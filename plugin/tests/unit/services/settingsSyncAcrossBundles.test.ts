/**
 * Settings sync across the plugin's two bundles.
 *
 * The export observer is started by the plugin's lifecycle code (the esbuild
 * bundle), while every import runs in the React bundle. Each bundle evaluates
 * its own copy of settingsSync.ts, so these tests load the module twice, the
 * way the two bundles do, over one preference store that notifies observers
 * synchronously on a change, as Zotero's does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import pkg from '../../../package.json';
import { WIZARD_VERSION } from '../../../src/utils/welcomeWizard';

const prefs: Record<string, unknown> = {};
const observers = new Map<symbol, { name: string; handler: (name: string) => void }>();

/** A preference write as Zotero's preference service makes it: observers hear a change, at once. */
function writePref(key: string, value: unknown): void {
    if (prefs[key] === value) return;
    prefs[key] = value;
    const name = `${pkg.config.prefsPrefix}.${key}`;
    for (const observer of [...observers.values()]) {
        if (observer.name === name) observer.handler(name);
    }
}

vi.mock('../../../src/utils/prefs', () => ({
    getPref: (key: string) => prefs[key],
    setPref: (key: string, value: unknown) => writePref(key, value),
    clearPref: (key: string) => { delete prefs[key]; },
}));

/** The sync location the module sees. */
let backend: ReturnType<typeof location> | null = null;
vi.mock('../../../src/services/conversationSync', async (importOriginal) => {
    const real = await importOriginal<any>();
    return { ...real, getConversationBackend: () => backend };
});

/** A sync location holding at most one settings document. */
function location(initial: object | null) {
    let text = initial ? JSON.stringify(initial) : null;
    return {
        readSettingsDocument: vi.fn(async () => text),
        settingsDocumentPresence: vi.fn(async () => (text ? 'present' as const : 'absent' as const)),
        writeSettingsDocument: vi.fn(async (json: string) => { text = json; return true; }),
    };
}

/** The last document this computer exchanged with the location. */
const STAMP = '2026-03-01T00:00:00.000Z';

/** A newer document from another computer that has a different theme. */
const otherComputersDocument = {
    format: 'alphainz.settings',
    version: 1,
    exportedBy: 'machine-B',
    exportedAt: '2026-03-02T10:00:00.000Z',
    values: { uiTheme: 'warm', maxModelRequests: 24 },
};

/** A fresh copy of the module, as one bundle evaluates it. */
async function bundleCopy() {
    vi.resetModules();
    return import('../../../src/services/conversationSync/settingsSync');
}

/** Long enough for the observer's debounced write to have happened. */
async function waitPastDebounce(): Promise<void> {
    await vi.advanceTimersByTimeAsync(5000);
}

beforeEach(() => {
    for (const key of Object.keys(prefs)) delete prefs[key];
    Object.assign(prefs, {
        welcomeWizardShownForVersion: WIZARD_VERSION,
        conversationSyncBackend: 'folder',
        settingsSyncStamp: STAMP,
        uiTheme: 'fresh',
        maxModelRequests: 24,
    });
    observers.clear();
    const zotero = (globalThis as any).Zotero;
    zotero.Users = { getLocalUserKey: () => 'machine-A' };
    zotero.Prefs.registerObserver = vi.fn((name: string, handler: (name: string) => void) => {
        const symbol = Symbol(name);
        observers.set(symbol, { name, handler });
        return symbol;
    });
    zotero.Prefs.unregisterObserver = vi.fn((symbol: symbol) => { observers.delete(symbol); });
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
    backend = null;
});

describe('settings sync with the observer and the import in different bundles', () => {
    it('writes the document a moment after a setting is changed here', async () => {
        const lifecycle = await bundleCopy();
        backend = location(null);
        lifecycle.startSettingsSyncObserver();
        try {
            writePref('uiTheme', 'warm');
            await waitPastDebounce();

            expect(backend.writeSettingsDocument).toHaveBeenCalledTimes(1);
            const written = JSON.parse(backend.writeSettingsDocument.mock.calls[0][0]);
            expect(written.exportedBy).toBe('machine-A');
            expect(written.values.uiTheme).toBe('warm');
        } finally {
            lifecycle.stopSettingsSyncObserver();
        }
    });

    it('does not write back the settings it took from another computer', async () => {
        const lifecycle = await bundleCopy();
        const react = await bundleCopy();
        expect(react).not.toBe(lifecycle);
        backend = location(otherComputersDocument);
        lifecycle.startSettingsSyncObserver();
        try {
            expect(await react.importSettingsNow()).toBe(true);
            expect(prefs.uiTheme).toBe('warm');
            expect(prefs.settingsSyncStamp).toBe(otherComputersDocument.exportedAt);

            await waitPastDebounce();

            // The other computer's document stays the newest one there.
            expect(backend.writeSettingsDocument).not.toHaveBeenCalled();
            expect(prefs.settingsSyncStamp).toBe(otherComputersDocument.exportedAt);
        } finally {
            lifecycle.stopSettingsSyncObserver();
        }
    });

    it('still writes a change made here after taking another computer\'s settings', async () => {
        const lifecycle = await bundleCopy();
        const react = await bundleCopy();
        backend = location(otherComputersDocument);
        lifecycle.startSettingsSyncObserver();
        try {
            await react.importSettingsNow();
            await waitPastDebounce();
            writePref('maxModelRequests', 40);
            await waitPastDebounce();

            expect(backend.writeSettingsDocument).toHaveBeenCalledTimes(1);
            const written = JSON.parse(backend.writeSettingsDocument.mock.calls[0][0]);
            expect(written.exportedBy).toBe('machine-A');
            expect(written.values).toMatchObject({ uiTheme: 'warm', maxModelRequests: 40 });
        } finally {
            lifecycle.stopSettingsSyncObserver();
        }
    });
});
