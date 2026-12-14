import type { WebMcpPermissions } from '@workspace/core/browser-contracts';
import { BrowserToolPermissions } from '../browser-tool-permissions';
import { expect, it, vi } from 'vitest';
import type { BrowserPaneOptions } from '@korus-dev/agent-ui-sdk/electron/browser';
import { BrowserPane } from '../browser-pane';

const sdk = vi.hoisted(() => ({ options: null as BrowserPaneOptions | null }));
vi.mock('@korus-dev/agent-ui-sdk/electron/browser', () => ({
  BrowserPane: class { constructor(options: BrowserPaneOptions) { sdk.options = options; } },
  browserPaneKey: (ownerId: string) => ownerId,
}));

it('keeps agent-based annotation and viewport payloads at the Electron host boundary', () => {
  const onAnnotation = vi.fn(), onViewportRequest = vi.fn();
  new BrowserPane({ onAnnotation, onViewportRequest });
  const annotation = { id: 'selection', ownerId: 'agent-a', browserId: 'primary', comment: 'Inspect this', url: 'https://example.com', selector: '#target', kind: 'element', rect: { x: 1, y: 2, width: 30, height: 40 } } satisfies Parameters<BrowserPaneOptions['onAnnotation']>[0];
  const request = { ownerId: 'agent-a', browserId: 'primary', requestId: 'viewport', viewport: { preset: 'custom', width: 800, height: 600 } } satisfies Parameters<NonNullable<BrowserPaneOptions['onViewportRequest']>>[0];
  const window = {} as Parameters<NonNullable<BrowserPaneOptions['onViewportRequest']>>[1];
  sdk.options!.onAnnotation(annotation);
  sdk.options!.onViewportRequest!(request, window);
  const { ownerId: annotationOwner, ...annotationFields } = annotation;
  const { ownerId: viewportOwner, ...viewportFields } = request;
  expect(onAnnotation).toHaveBeenCalledExactlyOnceWith({ ...annotationFields, agentId: annotationOwner });
  expect(onViewportRequest).toHaveBeenCalledExactlyOnceWith({ ...viewportFields, agentId: viewportOwner }, window);
  expect(annotation.ownerId).toBe('agent-a');
  expect(request.ownerId).toBe('agent-a');
});

it('remembers grants across agents and windows, rejects stale decisions and honors revocation', async () => {
  let settings: WebMcpPermissions | undefined;
  const policy = () => new BrowserToolPermissions(() => settings, async value => { settings = value; });
  const permissions = policy();
  new BrowserPane({ onAnnotation: vi.fn(), approveWebMcpTool: permissions.approve });
  const send = vi.fn();
  const sender = { send, mainFrame: {}, isDestroyed: () => false };
  const parent = { isDestroyed: () => false, webContents: sender } as unknown as Electron.BrowserWindow;
  const event = { sender, senderFrame: sender.mainFrame };
  const controller = new AbortController();
  const request = { ownerId: 'agent-a', browserId: 'primary', origin: 'https://example.com', name: 'lookup', input: {}, signal: controller.signal };
  const approve = sdk.options!.approveWebMcpTool!;
  const last = () => send.mock.calls.at(-1)![1];
  const denied = approve(request, parent);
  await permissions.resolve(event, last().id, 'deny');
  expect(await denied).toBe(false);
  expect(settings).toBeUndefined();
  const granted = approve(request, parent);
  const { id, prompt } = last();
  expect(prompt).toEqual({ id, agentId: request.ownerId, origin: request.origin });
  await permissions.resolve({ ...event, senderFrame: {} }, id, 'all');
  expect(settings).toBeUndefined();
  await permissions.resolve(event, id, 'site');
  expect(await granted).toBe(true);
  expect(last().prompt).toBeNull();
  expect(settings).toEqual({ allSites: false, origins: [request.origin] });
  const other = { ...request, ownerId: 'agent-b', browserId: 'second', name: 'update' };
  const anotherWindow = { ...parent, webContents: { ...sender, send: vi.fn() } } as unknown as Electron.BrowserWindow;
  expect(await policy().approve(other, anotherWindow)).toBe(true);
  expect(anotherWindow.webContents.send).not.toHaveBeenCalled();
  const different = { ...other, origin: 'https://sub.example.com' };
  const global = approve(different, parent);
  await permissions.resolve(event, last().id, 'all');
  expect(await global).toBe(true);
  expect(await policy().approve({ ...other, origin: 'https://example.net' }, anotherWindow)).toBe(true);
  settings = undefined;
  const stale = approve(request, parent);
  const token = last().id;
  controller.abort();
  await permissions.resolve(event, token, 'all');
  expect(await stale).toBe(false);
  expect(settings).toBeUndefined();
});
