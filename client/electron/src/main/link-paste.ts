import type { Clipboard } from 'electron';
import type { AppShortcutInput } from './app-shortcuts';

const bookmark = 'electron application/bookmark';

// The shortcut decision is synchronous. Only a paste needs an asynchronous clipboard read.
export function linkToPaste(input: AppShortcutInput, clipboard: Pick<Clipboard, 'read'>): Promise<string | null> | null {
  const primary = process.platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta;
  if (input.type !== 'keyDown' || !primary || input.shift || input.alt || input.key?.toLowerCase() !== 'v') return null;
  return clipboard.read().then(async items => {
    const item = items[0];
    if (items.length !== 1 || !item?.types.includes(bookmark)) return null;
    // Only synthesize a paste for a bookmark with no content Chromium can paste.
    if (item.types.some(type => type.startsWith('text/') || type.startsWith('image/'))) return null;
    return (await item.getType(bookmark)).url || null;
  }).catch(() => null);
}
