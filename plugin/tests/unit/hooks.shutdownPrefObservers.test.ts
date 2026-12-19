/**
 * Plugin shutdown releases the preference observers that startup registered.
 *
 * Disabling, removing or updating the plugin runs `onShutdown` only (the
 * window-unload cleanup runs when Zotero quits). An observer left registered
 * there keeps the old code answering preference changes next to the new
 * version's until Zotero restarts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockDisposeMuPDFWorker } = vi.hoisted(() => ({
    mockDisposeMuPDFWorker: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../src/ui/ui', () => ({
    BeaverUIFactory: {
        registerChatPanel: vi.fn(),
        removeChatPanel: vi.fn(),
        registerShortcuts: vi.fn(),
        unregisterShortcuts: vi.fn(),
        closeBeaverWindow: vi.fn(),
        closePreferencesWindow: vi.fn(),
        closeWindowsRenderedBy: vi.fn(),
    },
}));

vi.mock('../../src/beaver-extract', () => ({
    disposeMuPDFWorker: mockDisposeMuPDFWorker,
}));

vi.mock('../../react/ui/UIManager', () => ({
    uiManager: { cleanup: vi.fn() },
    restoreReaderSidebarWidthHandler: vi.fn(),
}));

vi.mock('../../src/services/protocolHandler', () => ({
    registerBeaverProtocolHandler: vi.fn(),
    unregisterBeaverProtocolHandler: vi.fn(),
}));

vi.mock('../../src/utils/backgroundTasks', () => ({
    cancelAllActiveTasks: vi.fn(),
}));

vi.mock('../../src/modules/zoteroContextMenu', () => ({
    initContextMenus: vi.fn(),
    cleanupContextMenus: vi.fn(),
}));

vi.mock('../../src/utils/locale', () => ({ initLocale: vi.fn() }));
vi.mock('../../src/utils/ztoolkit', () => ({ createZToolkit: vi.fn() }));
vi.mock('../../src/services/CitationService', () => ({
    CitationService: class MockCitationService {},
}));
vi.mock('../../src/services/database', () => ({ BeaverDB: class MockBeaverDB {} }));
vi.mock('../../src/services/backgroundExtractor', () => ({
    BackgroundExtractor: class MockBackgroundExtractor {
        start = vi.fn();
        stop = vi.fn().mockResolvedValue(undefined);
        processOnce = vi.fn().mockResolvedValue({ processed: false });
    },
}));
vi.mock('../../react/eventBus', () => ({ default: {} }));
vi.mock('../../src/utils/prefs', () => ({ getPref: vi.fn(), setPref: vi.fn() }));
vi.mock('../../src/utils/versionNotificationPrefs', () => ({
    addPendingVersionNotification: vi.fn(),
}));
vi.mock('../../react/constants/versionUpdateMessages', () => ({
    getAllVersionUpdateMessageVersions: vi.fn(() => []),
}));

function setupGlobals({ appShuttingDown }: { appShuttingDown: boolean }) {
    delete (Zotero as any).__alphainzMuPDFWorkerClient_hot;
    delete (Zotero as any).__alphainzMuPDFWorkerClient_background;

    (globalThis as any).Services = {
        startup: { shuttingDown: appShuttingDown },
        io: { newURI: vi.fn((uri: string) => uri) },
        obs: { addObserver: vi.fn(), removeObserver: vi.fn() },
    };

    (globalThis as any).Cc = {
        '@mozilla.org/content/style-sheet-service;1': {
            getService: vi.fn(() => ({
                sheetRegistered: vi.fn().mockReturnValue(false),
                unregisterSheet: vi.fn(),
                loadAndRegisterSheet: vi.fn(),
            })),
        },
    };

    (globalThis as any).Ci = {
        ...(globalThis as any).Ci,
        nsIFile: { DIRECTORY_TYPE: 1 },
        nsIStyleSheetService: { AUTHOR_SHEET: 'author' },
    };

    (globalThis as any).addon = {
        data: {
            alive: true,
            config: {
                addonRef: 'beaver',
                addonInstance: 'Beaver',
                addonID: 'beaver@test',
            },
        },
    };

    (globalThis as any).rootURI = 'chrome://beaver/';
    (globalThis as any).ztoolkit = { log: vi.fn(), unregisterAll: vi.fn() };

    Object.assign(globalThis.Zotero, {
        getMainWindows: vi.fn(() => []),
        getMainWindow: vi.fn(() => null),
        __alphainzShuttingDown: false,
        AlphainZ: {},
    });
}

describe('plugin shutdown', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        mockDisposeMuPDFWorker.mockResolvedValue(undefined);
    });

    it('unregisters the settings-sync and appearance observers', async () => {
        setupGlobals({ appShuttingDown: false });
        const hooks = (await import('../../src/hooks')).default;
        // The module copies hooks.ts holds, started as its startup starts them.
        const { startSettingsSyncObserver } = await import('../../src/services/conversationSync/settingsSync');
        const { startAppearanceObserver } = await import('../../src/utils/appearance');
        startSettingsSyncObserver();
        startAppearanceObserver();
        const registered = vi.mocked(Zotero.Prefs.registerObserver).mock.results.map((result) => result.value);
        expect(registered.length).toBeGreaterThan(0);

        await hooks.onShutdown();

        const released = vi.mocked(Zotero.Prefs.unregisterObserver).mock.calls.map(([symbol]) => symbol);
        const stillRegistered = registered.filter((symbol) => !released.includes(symbol));
        expect(stillRegistered.length).toBe(0);
    });
});
