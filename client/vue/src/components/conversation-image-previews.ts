import { conversationImageInput, readEmbeddedConversationImage } from '@workspace/core/conversation-images';
import type { Agent } from '@workspace/core/contracts';
import { provideHostCapabilities, provideImagePreviewCache, useHostCapabilities } from '@korus-dev/agent-ui-sdk';
import { appApi } from '../platform-api';

const imagePreviewBudgetBytes = 64 * 1024 * 1024;

/** The shell outlives the keyed conversation panes, including layout changes. */
export function provideConversationImageCache(): void {
  provideImagePreviewCache({ budgetBytes: imagePreviewBudgetBytes });
}

/** Keep attachment capabilities native; read conversation file images on their owning host. */
export function provideConversationImagePreviews(agent: () => Agent | null): void {
  const host = useHostCapabilities();
  // Native mobile hosts already provide their own reader and preview pool.
  if (!host || !appApi) return;
  provideHostCapabilities({
    ...host,
    async readImagePreview(reference) {
      const current = agent();
      const owner = current?.id; const api = appApi;
      if (owner && api && conversationImageInput(reference)) {
        const image = api.readConversationImage
          ? await api.readConversationImage(owner, reference)
          : await readEmbeddedConversationImage(reference, input => api.readConversationContent(owner, input));
        return owner === agent()?.id ? image : null;
      }
      // Native capabilities are opaque tokens or raw temporary paths, never file URLs.
      if (!/^\s*<?file:/i.test(reference)) {
        try {
          const preview = await host.readImagePreview?.(reference);
          if (preview) return preview;
        } catch { /* A project file is not a native attachment capability. */ }
      }
      const filePath = localImagePath(reference);
      if (!owner || !filePath || !appApi) return null;
      const preview = await appApi.previewAgentFile(owner, filePath);
      return preview.kind === 'image' ? preview.dataUrl ?? null : null;
    },
  }, {
    imagePreviewBudgetBytes, viewportImageLoading: true,
    imagePreviewOwner: () => {
      // Immutable image references already include the session and content ID.
      const owner = agent();
      return JSON.stringify([owner?.remoteConnectionId, owner?.provider, owner?.id]);
    },
  });
}

function localImagePath(reference: string): string | null {
  reference = reference.trim();
  if (reference.startsWith('<') && reference.endsWith('>')) reference = reference.slice(1, -1);
  if (/^[a-z]:[\\/]/i.test(reference)) return reference;
  if (!/^[a-z][a-z\d+.-]*:/i.test(reference)) return reference;
  try {
    const url = new URL(reference);
    if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return null;
    const filePath = decodeURIComponent(url.pathname);
    return /^\/[a-z]:\//i.test(filePath) ? filePath.slice(1) : filePath;
  } catch { return null; }
}
