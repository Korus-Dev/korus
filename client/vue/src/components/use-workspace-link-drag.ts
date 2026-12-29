import { inject, onScopeDispose, ref, type InjectionKey } from 'vue';
import { conversationLinkFromHref, provideLinkMenu, type ConversationLink } from '@korus-dev/agent-ui-sdk';
import { ElMessage } from 'element-plus';
import { translate } from '../i18n';

export const workspaceBrowserKey: InjectionKey<(agentId: string, url: string) => void> = Symbol('workspace-browser');

export function provideWorkspaceLinkMenu(agentId: () => string): void {
  const open = inject(workspaceBrowserKey, null);
  if (open) provideLinkMenu({
    openInApp: href => open(agentId(), href),
    labels: { inApp: translate('chat.openInBrowser') },
    onError: error => ElMessage.error(error instanceof Error ? error.message : String(error)),
  });
}

/** Captures the raw chat href and source agent before the browser resolves relative file links. */
export function useWorkspaceLinkDrag(openFile: (agentId: string, path: string) => void) {
  const openBrowser = inject(workspaceBrowserKey, null);
  const draggedLink = ref<{ agentId: string; link: ConversationLink } | null>(null);
  const clear = () => { draggedLink.value = null; };
  window.addEventListener('dragend', clear);
  window.addEventListener('drop', clear);
  window.addEventListener('blur', clear);
  onScopeDispose(() => {
    window.removeEventListener('dragend', clear);
    window.removeEventListener('drop', clear);
    window.removeEventListener('blur', clear);
  });

  function start(event: DragEvent): void {
    clear();
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const agentId = anchor?.closest('[data-conversation-agent-id]')?.getAttribute('data-conversation-agent-id');
    const href = anchor?.getAttribute('href');
    if (!agentId || !href || !event.dataTransfer || href.startsWith('#')) return;
    const link = conversationLinkFromHref(href);
    if (!link || (link.kind === 'external' && (!openBrowser || !/^https?:\/\//i.test(link.href)))) return;
    draggedLink.value = { agentId, link };
    event.dataTransfer.effectAllowed = 'copy';
  }

  function over(event: DragEvent): void {
    if (!draggedLink.value) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }

  function drop(event: DragEvent): void {
    const dragged = draggedLink.value;
    if (!dragged) return;
    event.preventDefault();
    event.stopPropagation();
    clear();
    const { agentId, link } = dragged;
    if (link.kind === 'external') openBrowser?.(agentId, link.href);
    else openFile(agentId, link.filepath ?? link.path);
  }

  return { draggedLink, start, over, drop };
}
