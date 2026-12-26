import { eventManager } from '../../react/events/eventManager';
import { isLibraryTabSelected } from './libraryPane';

/**
* Toggle the chat panel on and off.
* 
* @param win - The window to toggle the chat in.
* @param turnOn - Whether to turn the chat on or off.
*/
export function triggerToggleChat(win: Window) {
    win = Zotero.getMainWindow();
    const location = isLibraryTabSelected(win) ? 'library' : 'reader';
    eventManager.dispatch('toggleChat', { 
        location: location
    });
}
