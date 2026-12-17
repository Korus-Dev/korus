import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';
import { macSpellingSuggestions } from './mac-spelling';

export function installTextEditingMenu(window: BrowserWindow, appUrl: string): void {
  const contents = window.webContents;
  let generation = 0;
  window.on('blur', () => { generation++; });
  contents.on('before-mouse-event', (_event, input) => { if (input.type === 'mouseDown') generation++; });
  contents.on('before-input-event', (_event, input) => { if (input.type === 'keyDown') generation++; });
  contents.on('context-menu', (_event, params) => {
    const request = ++generation;
    const frame = params.frame;
    const isCurrent = () => request === generation && !window.isDestroyed() && frame !== null && frame === contents.mainFrame
      && frame.url.split('#', 1)[0] === appUrl;
    if (!params.isEditable || !frame || !isCurrent()) return;

    const flags = params.editFlags;
    const actions: MenuItemConstructorOptions[] = [
      { role: 'undo', enabled: !!flags.canUndo },
      { role: 'redo', enabled: !!flags.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: !!flags.canCut },
      { role: 'copy', enabled: !!flags.canCopy },
      { role: 'paste', enabled: !!flags.canPaste },
      { role: 'selectAll', enabled: !!flags.canSelectAll },
    ];
    const popup = (suggestions: string[]) => {
      if (!isCurrent()) return;
      const items = suggestions.map((label): MenuItemConstructorOptions => ({
        label,
        click: () => { if (isCurrent()) contents.replaceMisspelling(label); },
      }));
      if (items.length) items.push({ type: 'separator' });
      Menu.buildFromTemplate([...items, ...actions]).popup({ window, x: params.x, y: params.y });
    };
    // Chromium only marks misspellings in spellchecked fields. On macOS the flag
    // can be false even when its native spellchecker marked the word.
    if (params.misspelledWord && !params.dictionarySuggestions.length) {
      void macSpellingSuggestions(params.misspelledWord).then(popup, () => popup([]));
    } else {
      popup(params.misspelledWord ? params.dictionarySuggestions : []);
    }
  });
}
