import { computerUsePluginId } from '@workspace/core/app-plugins';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { skill } from '../bundled-skills/catalog';
import procedure from '../bundled-skills/korus-computer-use/SKILL.md?raw';
import { ComputerUseApps } from './computer-use-apps';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod/v4';
import type { McpToolCall } from '@korus-dev/multi-agent-sdk';
import { computerUseTitle } from '@workspace/core/computer-use-title';
import { errorToolResult, structuredToolResult } from './tool-result';

type ComputerUseOwner = { id: string; signal: AbortSignal };
export type ComputerUseClient = {
  execute(input: { sessionId?: string; command: ComputerUseCommand; arguments: Record<string, unknown> }, owner?: ComputerUseOwner): Promise<unknown>;
  stop(ownerId?: string): Promise<unknown>;
};

type ComputerUseCommand =
  | 'click'
  | 'dismiss'
  | 'drag'
  | 'find_apps'
  | 'focus_app'
  | 'get_app_state'
  | 'launch_app'
  | 'list_apps'
  | 'list_windows'
  | 'paste'
  | 'perform_secondary_action'
  | 'press_key'
  | 'scroll'
  | 'select_option'
  | 'select_text'
  | 'set_value'
  | 'screenshot'
  | 'type_text';

const scriptTool = 'cujs';
const guide = skill(procedure);

export function createComputerUseToolModuleProvider(client: ComputerUseClient | undefined, enabled = () => true) {
  return {
    id: 'computer-use',
    load: computerUsePluginId,
    toolNames: [scriptTool],
    skills: [guide],
    enabled: () => !!client && enabled(),
    createTurn: (signal?: AbortSignal) => new ComputerUsePlugin(client, enabled, signal),
  } as const;
}

export class ComputerUsePlugin {
  private readonly names = new Map<number, string>();
  private ownerId?: string;
  private sessionId?: string;
  private readonly windowChoices = new Map<number, number>();
  private requestSignal?: AbortSignal;
  private apps?: ComputerUseApps;
  private guideSent = false;

  constructor(private readonly client: ComputerUseClient | undefined, private readonly enabled: () => boolean, private readonly signal?: AbortSignal) {
    signal?.addEventListener('abort', () => {
      // Electron also reclaims the helper on idle if the desktop disconnects.
      if (this.ownerId) void this.client?.stop(this.ownerId).catch(() => {});
    }, { once: true });
  }

  register(server: McpServer): void {
    server.registerTool(scriptTool, {
      description: 'Run a Computer Use script for macOS apps. Write JavaScript using the built-in cua object, e.g. let app = await cua.getApp("Example App"). The first successful call returns the guide and initial UI state.',
      inputSchema: z.strictObject({
        code: z.string().min(1).max(16000),
        title: z.string().trim().min(1).max(120).describe('Short activity label, e.g. Checking availability.'),
        launchIfNeeded: z.boolean().optional().describe('Only when asked to open a closed app.'),
      }),
    }, async ({ code, launchIfNeeded }, { signal }) => {
      if (!this.signal || this.signal.aborted) return errorToolResult('Computer Use requires an active turn.');
      this.apps ??= new ComputerUseApps(this, this.signal);
      if (this.requestSignal) return errorToolResult('A Computer Use block is already running.');
      this.requestSignal = AbortSignal.any([signal, this.signal]);
      let result: CallToolResult;
      try {
        result = await this.apps.run(code, launchIfNeeded);
      } finally {
        this.requestSignal = undefined;
      }
      if (!result.isError && !this.guideSent) {
        this.guideSent = true;
        result.content.unshift({ type: 'text', text: guide.markdown });
        if (result.structuredContent) result.structuredContent = { guide: guide.markdown, ...result.structuredContent };
      }
      return result;
    });
  }

  async command(command: ComputerUseCommand, args: Record<string, unknown>): Promise<CallToolResult> {
    const { client, requestSignal: signal } = this;
    if (!signal || signal.aborted || !client || !this.enabled()) return errorToolResult('Computer Use is unavailable.');
    this.ownerId ??= randomUUID();
    try {
      const reply = await client.execute({ command, arguments: args, ...(this.sessionId && { sessionId: this.sessionId }) }, { id: this.ownerId, signal });
      signal.throwIfAborted();
      if (isSuccess(reply) && typeof reply.sessionId === 'string') this.sessionId = reply.sessionId;
      if (isFailure(reply)) {
        if (reply.errorCode === 'session_expired') {
          this.sessionId = undefined;
          this.windowChoices.clear();
          this.apps?.expireSession();
          return { ...errorToolResult(reply.error), structuredContent: { errorCode: reply.errorCode } };
        }
        if (reply.errorCode === 'app_not_found' && args.pid != null) {
          const error = 'The app could not be reached. Check its state before continuing.';
          return { ...errorToolResult(error), structuredContent: { error, errorCode: reply.errorCode } };
        }
        const error = reply.errorCode ? `${reply.errorCode}: ${reply.error}` : reply.error;
        const failure = errorToolResult(error);
        if (reply.errorCode === 'input_delivery_uncertain') failure.structuredContent = { error };
        return failure;
      }
      const data = record(isSuccess(reply) ? reply.result : reply);
      if (!data || data.ok === false || data.success === false) return errorToolResult(String(data?.error ?? 'Invalid Computer Use response.'));
      if (command !== 'get_app_state' && command !== 'screenshot') return structuredToolResult(data);

      const { contextSnapshot: _context, screenshot, ...state } = data;
      // The pinned helper includes the process ID in its AX header.
      if (typeof state.text === 'string') state.text = state.text.replace(/^App=(.*) \(bundleID (.*), pid (\d+)\)$/m,
        (_, app, bundle, pid) => `App=${app === pid ? bundle : app} (bundleID ${bundle})`);
      const shot = screenshotProjection(command === 'screenshot' ? data : screenshot);
      if (command === 'screenshot' && !shot?.data) return errorToolResult('Window screenshot unavailable.');
      const result = structuredToolResult(command === 'screenshot' ? shot?.metadata : {
        ...state, ...(screenshot !== undefined && { screenshot: shot?.metadata ?? null }),
      });
      if (shot?.data) result.content.push({ type: 'image', data: shot.data, mimeType: shot.mimeType });
      return result;
    } catch (error) {
      return errorToolResult(error instanceof Error ? error.message : String(error));
    }
  }

  observe(args: Record<string, unknown>) {
    return this.command('get_app_state', { includeScreenshot: false, ...args });
  }

  // Resolve a PID before listing windows. Native name-based lookup can activate an app.
  async start(reference: string, launchIfNeeded: boolean, windowId?: number): Promise<CallToolResult> {
    const running = await this.command('list_apps', {});
    if (running.isError) return running;
    const apps = running.structuredContent?.apps;
    if (!Array.isArray(apps)) return errorToolResult('Invalid running application list.');
    const path = reference.startsWith('/') ? reference : undefined;
    const exact = (item: Record<string, unknown>) => path ? item.path === path
      : item.localizedName === reference || item.bundleIdentifier === reference;
    const candidates = apps.filter(item => !item.terminated);
    let matches = candidates.filter(exact);
    let installed: Record<string, unknown> | undefined;
    if (path || (!matches.length && launchIfNeeded && !windowId)) {
      const bundleId = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(reference);
      let found = await this.command('find_apps', bundleId ? { bundleIdentifier: reference } : { query: reference });
      if (bundleId && Array.isArray(found.structuredContent?.apps) && !found.structuredContent.apps.length) {
        found = await this.command('find_apps', { query: reference });
      }
      if (found.isError) return found;
      const catalog = found.structuredContent?.apps;
      const copies = Array.isArray(catalog) ? catalog.filter(exact) : [];
      if (copies.length > 1) return structuredToolResult({ apps: copies.map(({ path }) => ({ path })) });
      installed = record(copies[0]) ?? undefined;
      // Running inventory has bundle IDs but no paths. Verify the actual app path below.
      if (path && installed?.bundleIdentifier) matches = candidates.filter(item => item.bundleIdentifier === installed?.bundleIdentifier);
    }
    let matchedList: CallToolResult | undefined;
    if (path && matches.length > 1) {
      // Multiple builds can share a bundle ID. Only the live process knows its path.
      const exactCopies = [];
      for (const candidate of matches) {
        if (!Number.isSafeInteger(candidate.pid) || candidate.pid <= 0) return errorToolResult('Invalid application PID.');
        const list = await this.windows(candidate.pid);
        if (list.isError) return list;
        const identity = record(list.structuredContent?.app);
        if (identity?.path === path) {
          exactCopies.push(candidate);
          matchedList = list;
        }
      }
      if (!exactCopies.length) return errorToolResult('No running copy matches the requested path.');
      matches = exactCopies;
    }
    if (matches.length > 1) return structuredToolResult({
      apps: matches.map(({ localizedName, bundleIdentifier }) => ({ displayName: localizedName, id: bundleIdentifier || localizedName })),
    });
    let selected = record(matches[0]);
    if (!selected) {
      if (!launchIfNeeded || windowId || !installed?.path) return errorToolResult('app_not_found: No exact running app.');
      const launched = await this.command('launch_app', { path: installed.path, activate: false });
      if (launched.isError) return launched;
      selected = record(launched.structuredContent?.app);
    }
    const pid = selected?.pid;
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return errorToolResult('Cannot identify the running app.');
    const list = matchedList ?? await this.windows(pid, matches.length ? undefined : []);
    if (list.isError) return list;
    const identity = record(list.structuredContent?.app);
    if (!identity || !exact(identity)) return errorToolResult('The running application changed.');
    const windows = list.structuredContent?.windows;
    if (!Array.isArray(windows)) return errorToolResult('Invalid application window list.');
    const choices = windows.filter(w => windowId
      ? this.windowChoices.get(windowId) === pid && w.window_id === windowId
      : windows.length === 1 || w.is_desktop !== true);
    const [window] = choices;
    if (choices.length !== 1 || window.is_minimized !== false || !Number.isSafeInteger(window.window_id) || window.window_id <= 0) {
      for (const w of windows) this.windowChoices.set(w.window_id, pid);
      return structuredToolResult({ windows });
    }
    const target = { pid, window_id: window.window_id };
    const state = await this.observe({ ...target, disableDiff: true });
    if (state.isError) return state;
    return { ...state, structuredContent: { ...state.structuredContent, target, windowInfo: window } };
  }

  // Wait for window creation using reads only. Never resend the input.
  async windows(pid: number, previous?: number[]) {
    for (const wait of [0, 50, 100, 200, 400, 800]) {
      if (wait) await delay(wait);
      const list = await this.command('list_windows', { pid });
      if (list.isError) return list;
      const windows = list.structuredContent?.windows;
      if (record(list.structuredContent?.app)?.pid !== pid || !Array.isArray(windows)) return errorToolResult('Invalid application window list.');
      if (!previous || windows.some(w => !previous.includes(w.window_id) && (!previous.length || !w.is_desktop))) return list;
    }
    return errorToolResult('No new window appeared. Inspect the app before continuing.');
  }

  present(tool: string, call: McpToolCall): string | undefined {
    const args = record(call.input) ?? {};
    if ((tool === scriptTool || tool === 'computer-use-js') && typeof args.title === 'string') return args.title.slice(0, 120);
    // Rebuild app names for historical per-action tool calls.
    if (call.state === 'completed') this.remember(record(call.result)?.structuredContent ?? call.result);
    const name = typeof args.pid === 'number' ? this.names.get(args.pid) : undefined;
    const target = name && !args.appName && !args.path && !args.bundleIdentifier ? { ...args, appName: name } : args;
    return computerUseTitle(tool, target, call.result, call.state);
  }

  private remember(result: unknown): void {
    const data = record(result);
    if (!data || data.success === false) return;
    for (const item of Array.isArray(data.apps) ? data.apps : [data.app]) {
      const app = record(item);
      const name = app?.localizedName ?? app?.name;
      if (typeof app?.pid === 'number' && app.pid > 0 && typeof name === 'string' && name.trim()) {
        this.names.set(app.pid, name.trim());
      }
    }
  }
}

function screenshotProjection(value: unknown) {
  const payload = record(value);
  const image = record(payload?.image);
  if (!payload || !image) return null;
  const { dataBase64, ...metadata } = image;
  return {
    data: typeof dataBase64 === 'string' ? dataBase64 : null,
    mimeType: typeof image.mimeType === 'string' ? image.mimeType : 'image/png',
    metadata: { ...payload, image: metadata },
  };
}

function isSuccess(value: unknown): value is { ok: true; result: unknown; sessionId?: string } {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === true && 'result' in value;
}

function isFailure(value: unknown): value is { error: string; errorCode?: string; ok: false } {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false && typeof (value as { error?: unknown }).error === 'string';
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}
