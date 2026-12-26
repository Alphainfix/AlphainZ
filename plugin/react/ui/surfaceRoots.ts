import type React from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * Every React root this copy of the bundle has mounted, keyed by its
 * container. A root stays registered when its container leaves the document
 * (a Zotero 11 library view closing with the library sidebar inside), so
 * `unmountAllRoots` still reaches it.
 */
const rootsMap = new Map<HTMLElement, Root>();

/** Render `element` into `domElement`, replacing any root already there. */
export function mountRoot(domElement: HTMLElement, element: React.ReactNode): Root {
    unmountFromElement(domElement);
    const root = createRoot(domElement);
    rootsMap.set(domElement, root);
    root.render(element);
    return root;
}

/** Unmount the React root rendered into a DOM element, if there is one. */
export function unmountFromElement(domElement: HTMLElement): boolean {
    const root = rootsMap.get(domElement);
    if (!root) return false;
    rootsMap.delete(domElement);
    root.unmount();
    return true;
}

/** Unmount every root, including those whose container left the document. */
export function unmountAllRoots(): number {
    const roots = Array.from(rootsMap.values());
    rootsMap.clear();
    for (const root of roots) {
        try {
            root.unmount();
        } catch (error) {
            Zotero.logError(error as Error);
        }
    }
    return roots.length;
}
