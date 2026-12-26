import React from 'react';
import { Provider } from 'jotai';
import LibrarySidebar from '../components/LibrarySidebar';
import ReaderSidebar from '../components/ReaderSidebar';
import LanguageBoundary from '../components/LanguageBoundary';
import { store } from '../store';
import { mountRoot } from './surfaceRoots';
import { applyAppearance } from '../../src/utils/appearance';
import { getBundleWindow } from '../../src/ui/bundleWindow';
import { activeItemPane, createSidebarMount, placeLibraryMount, sidebarMountId } from '../../src/ui/libraryPane';
import type { SidebarLocation } from '../../src/ui/libraryPane';

/** Render a sidebar into its container in the main window. */
export function renderAiSidebar(domElement: HTMLElement, location: SidebarLocation) {
    return mountRoot(
        domElement,
        <Provider store={store}>
            <LanguageBoundary root={domElement}>
                {location === 'library' ? <LibrarySidebar /> : <ReaderSidebar />}
            </LanguageBoundary>
        </Provider>,
    );
}

/**
 * The library sidebar's mount point. Held by reference: when a Zotero 11
 * library view closes with the sidebar inside, the mount leaves the document
 * with it, and the next library view adopts it with its React tree intact.
 */
let libraryMount: Element | null = null;

/**
 * Keep this window's library sidebar in the item pane of its active library
 * view (see `src/ui/libraryPane.ts`), creating the sidebar the first time the
 * window has one.
 *
 * @returns Whether the sidebar is in the active library view.
 */
export function syncLibrarySidebar(): boolean {
    const win = getBundleWindow();
    if (!win || win.closed || !win.document) return false;

    if (!libraryMount || libraryMount.ownerDocument !== win.document) {
        libraryMount = win.document.getElementById(sidebarMountId('library'));
    }
    if (libraryMount) return placeLibraryMount(win, libraryMount) !== null;

    const pane = activeItemPane(win);
    if (!pane) return false;
    const { mountPoint, reactContainer } = createSidebarMount(win.document, 'library');
    pane.appendChild(mountPoint);
    libraryMount = mountPoint;
    // After the append: it themes the panes it finds in the document.
    applyAppearance();
    renderAiSidebar(reactContainer, 'library');
    return true;
}
