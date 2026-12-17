import { randomUUID } from 'node:crypto';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import type { BrowserPaneOptions } from '@korus-dev/agent-ui-sdk/electron/browser';
import { isWebMcpOrigin, type WebMcpDecision, type WebMcpPermissions } from '@workspace/core/browser-contracts';
import { sendAppCommand } from './ipc-events';

export class BrowserToolPermissions {
  private readonly pending = new Map<string, { sender: WebContents; answer: (decision: WebMcpDecision) => void }>();
  private saving = Promise.resolve();

  constructor(
    private readonly read: () => WebMcpPermissions | undefined,
    private readonly save: (settings: WebMcpPermissions) => Promise<void>,
  ) {}

  private allowed(origin: string): boolean {
    const settings = this.read();
    return settings?.allSites === true || settings?.origins.includes(origin) === true;
  }

  readonly approve: NonNullable<BrowserPaneOptions['approveWebMcpTool']> = async ({ ownerId, origin, signal }, window) => {
    if (signal.aborted || window.isDestroyed() || !isWebMcpOrigin(origin)) return false;
    if (this.allowed(origin)) return true;

    const sender = window.webContents;
    const id = randomUUID();
    const promise = new Promise<WebMcpDecision>(answer => this.pending.set(id, { sender, answer }));
    const deny = () => this.pending.get(id)?.answer('deny');
    signal.addEventListener('abort', deny, { once: true });
    const timeout = setTimeout(deny, 35_000);
    let decision: WebMcpDecision;
    try {
      const prompt = { id, agentId: ownerId, origin };
      sendAppCommand(sender, { type: 'browser-tool-permission', id, prompt });
      decision = await promise;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', deny);
      this.pending.delete(id);
      if (!sender.isDestroyed()) sendAppCommand(sender, { type: 'browser-tool-permission', id, prompt: null });
    }
    if (decision !== 'site' && decision !== 'all') return false;

    // Two windows can grant different origins at once. Merge with the latest saved settings.
    const write = this.saving.then(async () => {
      if (signal.aborted || window.isDestroyed()) return;
      const current = this.read() ?? { allSites: false, origins: [] };
      await this.save(decision === 'all' ? { ...current, allSites: true }
        : { ...current, origins: [...new Set([...current.origins, origin])] });
    });
    this.saving = write.catch(() => {});
    await write;
    return !signal.aborted && !window.isDestroyed() && this.allowed(origin);
  };

  async resolve(event: unknown, id: string, decision: WebMcpDecision): Promise<void> {
    const pending = this.pending.get(id);
    const { sender, senderFrame } = event as IpcMainInvokeEvent;
    if (!pending || pending.sender !== sender || sender.isDestroyed() || sender.mainFrame !== senderFrame) return;
    pending.answer(decision);
  }
}
