import { h } from 'vue';
import { product } from '@workspace/core/product';

import { translate } from '../i18n';
import { appMessageBox } from '../shared/dialog/message-box';
import type { Team } from '@workspace/core/contracts';

export async function confirmCloseTeam(team: Team, signal?: AbortSignal): Promise<'close' | null> {
  const message = `Agents, missions and quick chats will be removed from ${product.name}. Mission worktrees will not be deleted.`;
  let cancel: (() => void) | undefined;
  const dismiss = () => cancel?.();
  signal?.addEventListener('abort', dismiss);
  try {
    await appMessageBox.confirm(
      signal ? actions => {
        cancel = actions.cancel;
        if (signal.aborted) queueMicrotask(dismiss);
        return h('span', message);
      } : message,
      `Close ${team.name}?`,
      {
        cancelButtonText: translate('common.cancel'),
        confirmButtonText: translate('surface.team-close-confirmation.closeTeam'),
        type: 'warning',
      },
    );
    return 'close';
  } catch {
    // Element Plus rejects when the user cancels or closes the confirmation.
    return null;
  } finally {
    signal?.removeEventListener('abort', dismiss);
  }
}
