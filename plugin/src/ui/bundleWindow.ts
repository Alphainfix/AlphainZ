/**
 * The main window a copy of the React bundle serves.
 *
 * Every main window loads its own copy of the bundle (`registerChatPanel`), so
 * that copy's module state — its React roots, its `uiManager`, its notifier
 * observers — belongs to that window. `Zotero.getMainWindow()` is instead the
 * most recently focused main window, which with several open (Zotero 11) can
 * be another one. A copy learns its window when its first pane is rendered.
 *
 * The esbuild bundle serves every window and never records one, so there this
 * falls back to `Zotero.getMainWindow()`.
 */

let bundleWindow: Window | null = null;

/** Record the window this copy of the bundle was loaded into. The first call wins. */
export function setBundleWindow(win: Window | null | undefined): void {
    if (win && !bundleWindow) bundleWindow = win;
}

/**
 * This copy's main window, or the most recently focused one before it is
 * known. A closed window is still returned: a copy tearing down must not act
 * on another window, and callers already skip a closed one.
 */
export function getBundleWindow(): Window {
    return bundleWindow ?? Zotero.getMainWindow();
}
