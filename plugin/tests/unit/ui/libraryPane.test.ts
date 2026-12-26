// @vitest-environment jsdom
/**
 * Where the library sidebar goes when Zotero 11 gives every library tab its
 * own item pane, and how a window without a library view gets one.
 */
import { describe, expect, it, vi } from 'vitest';
import {
    activeItemPane,
    ensureLibraryView,
    isLibraryTabSelected,
    isLibraryTabType,
    isOwnTabEvent,
    placeLibraryMount,
    selectLibraryTab,
} from '../../../src/ui/libraryPane';

function windowWith(itemPane: HTMLElement | null, tabs: any = {}, pane: any = {}) {
    return { closed: false, document, ZoteroPane: { itemPane, ...pane }, Zotero_Tabs: tabs } as unknown as Window;
}

function pane(id: string): HTMLElement {
    const el = document.createElement('div');
    el.id = id;
    const content = document.createElement('div');
    content.className = 'content';
    el.appendChild(content);
    document.body.appendChild(el);
    return el;
}

describe('library tab types', () => {
    it('treats Zotero 11 loading states as library tabs', () => {
        expect(isLibraryTabType('library')).toBe(true);
        expect(isLibraryTabType('library-loading')).toBe(true);
        expect(isLibraryTabType('library-unloaded')).toBe(true);
        expect(isLibraryTabType('reader')).toBe(false);
        expect(isLibraryTabType('reader-loading')).toBe(false);
        expect(isLibraryTabType('note')).toBe(false);
        expect(isLibraryTabType(undefined)).toBe(false);
    });

    it("prefers Zotero's own selected-library flag", () => {
        expect(isLibraryTabSelected(windowWith(null, { selectedIsLibrary: true, selectedType: 'odd' }))).toBe(true);
        expect(isLibraryTabSelected(windowWith(null, { selectedType: 'library-loading' }))).toBe(true);
        expect(isLibraryTabSelected(windowWith(null, { selectedType: 'reader' }))).toBe(false);
        expect(isLibraryTabSelected(null)).toBe(false);
    });

    it("ignores another window's tab notifications", () => {
        const tabs = { isOwnTabEvent: (extraData: any, id: string) => extraData?.[id]?.windowID === 7 };
        const win = windowWith(null, tabs);
        expect(isOwnTabEvent(win, { 'zotero-pane': { windowID: 7 } }, 'zotero-pane')).toBe(true);
        expect(isOwnTabEvent(win, { 'zotero-pane': { windowID: 8 } }, 'zotero-pane')).toBe(false);
        // Before Zotero 11 there is one main window.
        expect(isOwnTabEvent(windowWith(null, {}), {}, 'zotero-pane')).toBe(true);
    });

    it('selects the library tab by the API Zotero offers', () => {
        const zotero11 = { selectLibraryTab: vi.fn(), select: vi.fn() };
        selectLibraryTab(windowWith(null, zotero11));
        expect(zotero11.selectLibraryTab).toHaveBeenCalled();
        expect(zotero11.select).not.toHaveBeenCalled();

        const zotero10 = { select: vi.fn() };
        selectLibraryTab(windowWith(null, zotero10));
        expect(zotero10.select).toHaveBeenCalledWith('zotero-pane');
    });
});

describe('placeLibraryMount', () => {
    it('reports no pane while the window has no library view', () => {
        document.body.innerHTML = '';
        const mount = document.createElement('div');
        const win = windowWith(null, {}, { libraryViews: [] });
        expect(activeItemPane(win)).toBeNull();
        expect(placeLibraryMount(win, mount)).toBeNull();
        expect(mount.parentElement).toBeNull();
    });

    it("finds Zotero 10's item pane by its id", () => {
        document.body.innerHTML = '';
        const only = pane('zotero-item-pane');
        expect(activeItemPane(windowWith(null))).toBe(only);
    });

    it("moves into the active view's pane and uncovers what it hid in the previous one", () => {
        document.body.innerHTML = '';
        const first = pane('zotero-item-pane');
        const second = pane('zotero-item-pane-tab-b');
        const mount = document.createElement('div');
        first.appendChild(mount);
        (first.querySelector('.content') as HTMLElement).style.display = 'none';

        expect(placeLibraryMount(windowWith(second), mount)).toBe(second);
        expect(mount.parentElement).toBe(second);
        expect((first.querySelector('.content') as HTMLElement).style.display).toBe('');
    });

    it('reattaches a mount left behind by a closed view', () => {
        document.body.innerHTML = '';
        const closed = pane('zotero-item-pane');
        const mount = document.createElement('div');
        closed.appendChild(mount);
        closed.remove();
        const next = pane('zotero-item-pane-tab-c');

        expect(placeLibraryMount(windowWith(next), mount)).toBe(next);
        expect(mount.isConnected).toBe(true);
    });
});

describe('ensureLibraryView', () => {
    it('leaves a window that has a library view alone', async () => {
        const tabs = { selectLibraryTab: vi.fn() };
        const win = windowWith(null, tabs, { libraryViews: [{}], libraryView: {} });
        await expect(ensureLibraryView(win)).resolves.toBe(true);
        expect(tabs.selectLibraryTab).not.toHaveBeenCalled();
    });

    it('opens the library tab of a window restored on a reader and waits for its view', async () => {
        const view = {};
        const tabs = { selectedID: 'tab-1', selectLibraryTab: vi.fn() };
        const zp: any = {
            libraryViews: [],
            libraryView: null,
            loadedPromise: Promise.resolve(),
            waitForLibraryView: vi.fn(async () => view),
        };
        const win = windowWith(null, tabs, zp);
        await expect(ensureLibraryView(win)).resolves.toBe(true);
        expect(tabs.selectLibraryTab).toHaveBeenCalled();
        expect(zp.waitForLibraryView).toHaveBeenCalledWith('tab-1');
    });

    it('reports failure when the tab closes before its view loads', async () => {
        const tabs = { selectedID: 'tab-1', selectLibraryTab: vi.fn() };
        const zp: any = {
            libraryViews: [],
            libraryView: null,
            loadedPromise: Promise.resolve(),
            waitForLibraryView: vi.fn(async () => null),
        };
        await expect(ensureLibraryView(windowWith(null, tabs, zp))).resolves.toBe(false);
    });

    it('needs nothing on Zotero 7–10', async () => {
        await expect(ensureLibraryView(windowWith(null, {}, {}))).resolves.toBe(true);
    });
});
