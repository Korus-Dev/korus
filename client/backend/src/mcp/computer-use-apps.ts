import { setTimeout as delay } from 'node:timers/promises';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod/v4';
import type { ComputerUsePlugin } from './computer-use-tools';
import { ComputerUseScript } from './computer-use-script';
import { errorToolResult, structuredToolResult } from './tool-result';

const index = z.number().int().nonnegative();
const text = z.string().min(1);
const target = z.object({ pid: index.positive(), window_id: index.positive() });
const windowInfo = z.object({ window_id: index.positive(), is_key: z.boolean().optional(), is_desktop: z.boolean().optional(),
  has_sheet: z.boolean().optional(), is_minimized: z.boolean() });
const menu = z.literal('menu_bar').optional();
const capture = { imageFormat: z.enum(['jpeg', 'png']).optional(), maxImageWidth: index.min(320).max(16384).optional() };
const screenshotOptions = z.strictObject({
  emit: z.boolean().optional(), scope: z.enum(['window', 'screen']).default('window'), displayId: index.positive().optional(), ...capture,
}).refine(o => !o.displayId || o.scope === 'screen', 'displayId requires a screen capture.');
const readOptions = z.strictObject({
  emit: z.boolean().optional(), disableDiffing: z.boolean().optional(), accessibilityScope: menu,
  rootElementIndex: index.optional(), maxDepth: index.max(30).optional(), maxNodes: index.positive().max(10000).optional(),
  maxTextCharacters: index.positive().max(100000).optional(), waitForText: text.max(500).optional(),
  timeoutMs: index.positive().max(15000).optional(), ...capture,
});
const selector = z.strictObject({ title: text.optional(), role: text.optional(), description: text.optional(),
  subrole: text.optional(), value: text.optional(), occurrence: index.positive().optional() })
  .refine(value => Object.keys(value).some(key => key !== 'occurrence'));
const bounds = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() });
const mapping = z.object({
  window: z.object({ bounds }),
  image: z.object({ scaleFactor: z.number().positive() }),
});
const field = z.object({ role: z.enum(['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSearchField']),
  frame: bounds.optional(), focused: z.literal(true), settable: z.literal(true), index: text, value: z.string().nullish() });

type App = {
  target: z.infer<typeof target>;
  window: z.infer<typeof windowInfo>;
  pixels?: z.infer<typeof mapping>;
  selection?: { matches: (current: z.infer<typeof field>) => boolean; location?: number; length?: number };
  edit?: { index: string; matches: (value: string) => boolean };
  needsFullState?: boolean;
  needsObservation?: boolean;
};

class RecoverableActionError extends Error {
  constructor(message: string, readonly app: App) { super(message); }
}

function unwrap(result: CallToolResult) {
  if (result.isError) throw new Error(result.content.find(item => item.type === 'text')?.text ?? 'Computer Use failed.');
  return result.structuredContent ?? {};
}

// Never expose a bound target or the helper's debug tree, even on a failed block.
function outputData(data: Record<string, unknown> = {}): Record<string, unknown> {
  if (typeof data.text !== 'string') return data.apps || data.windows || data.actionResult ? data : {};
  return data.screenshotError ? { text: data.text, screenshotError: data.screenshotError } : { text: data.text };
}

function checkState(data: Record<string, unknown>, bound: App['target'], menuBar = false, failure?: string) {
  const state = z.object({ app: z.object({ pid: z.number() }), window_id: z.number().optional(), text: z.string(),
    settling: z.object({ timedOut: z.boolean().optional() }).optional() }).safeParse(data).data;
  if (!state || state.app.pid !== bound.pid || (!menuBar && state.window_id !== bound.window_id) || state.settling?.timedOut) {
    throw new Error(failure ?? 'The app or window changed or did not settle. Inspect before continuing.');
  }
  return state.text;
}

function position(app: App, point: unknown) {
  const [x, y] = z.tuple([index, index]).parse(point);
  if (!app.pixels) throw new Error('Capture the target window first.');
  const { window: { bounds }, image: { scaleFactor: scale } } = app.pixels;
  if (x >= bounds.width * scale || y >= bounds.height * scale) throw new Error('Point outside the window.');
  return { x: bounds.x + x / scale, y: bounds.y + y / scale };
}

function control(value: unknown) {
  return typeof value === 'number' ? { element_index: index.parse(value) } : { selector: selector.parse(value) };
}

function safeShortcut(w: App['window']) {
  return w.is_key === true && w.has_sheet === false && !w.is_minimized;
}

// AX selection offsets and JavaScript string indices both count UTF-16 code units.
function expectedEdit(before: string, inserted: string, selection?: App['selection']) {
  if (selection?.location != null && selection.length != null) {
    const { location, length } = selection;
    const expected = before.slice(0, location) + inserted + before.slice(location + length);
    return (value: string) => value === expected;
  }
  // With no explicit range the native control may replace all or insert at its caret.
  return (value: string) => {
    if (value === inserted && value !== before) return true;
    if (value.length !== before.length + inserted.length) return false;
    // Find the earliest possible insertion, allowing repeated characters at either edge.
    let start = before.length;
    while (start && before[start - 1] === value[start - 1 + inserted.length]) start--;
    const offset = value.indexOf(inserted, start);
    return offset >= 0 && value.startsWith(before.slice(0, offset));
  };
}

export class ComputerUseApps {
  private readonly script: ComputerUseScript;
  private readonly apps: App[] = [];
  private busy = false;
  private output?: CallToolResult;
  private baseline?: { app: App; result: CallToolResult };

  constructor(private readonly plugin: ComputerUsePlugin, private readonly signal: AbortSignal) {
    this.script = new ComputerUseScript(signal);
    signal.addEventListener('abort', () => { if (!this.busy) this.script.dispose(); }, { once: true });
  }

  async run(code: string, launchIfNeeded = false): Promise<CallToolResult> {
    this.busy = true;
    try {
      await this.script.run(code, request => this.dispatch(request, launchIfNeeded));
      if (this.baseline && this.output === this.baseline.result) this.baseline.app.needsFullState = false;
      const data = outputData(this.output?.structuredContent);
      const image = this.output?.content.find(item => item.type === 'image');
      // A structured result shadows the guide, AX text and images in some MCP clients.
      const content: CallToolResult['content'] = [];
      if (typeof data.text === 'string') content.push({ type: 'text', text: data.text });
      if (image) content.push(image);
      if (content.length && !data.screenshotError) return { content, isError: false };
      return structuredToolResult(data, { text: JSON.stringify(data) });
    } catch (cause) {
      const bindingsReset = this.signal.aborted || !(cause instanceof RecoverableActionError);
      if (bindingsReset) {
        this.script.dispose();
        this.apps.length = 0;
      } else {
        this.script.discardPending();
        cause.app.pixels = undefined;
        cause.app.needsFullState = true;
      }
      const error = (cause instanceof Error ? cause.message : String(cause)).slice(0, 500);
      const result = errorToolResult(error);
      const observation = outputData(this.output?.structuredContent);
      if (typeof observation?.text === 'string') result.content.push({ type: 'text', text: observation.text });
      else if (observation?.windows || observation?.apps) result.content.push({ type: 'text', text: JSON.stringify(observation) });
      return { ...result, structuredContent: { ...observation, error, bindingsReset } };
    } finally {
      this.baseline = undefined;
      this.output = undefined;
      this.busy = false;
      if (this.signal.aborted) this.script.dispose();
    }
  }

  private async dispatch(request: unknown, launchIfNeeded: boolean) {
    const [method, id, ...args] = z.tuple([text, index.nullable()]).rest(z.unknown()).parse(request);
    const [a, b, c] = args;
    if (method === 'listApps' || method === 'getState') {
      const { emit } = z.strictObject({ emit: z.boolean().optional() }).parse(a ?? {});
      const data = unwrap(await this.plugin.command('list_apps', {}));
      const apps = z.array(z.object({ localizedName: z.string().nullish(), bundleIdentifier: z.string().nullish(), terminated: z.boolean().optional() }))
        .parse(data.apps).flatMap(item => {
          const id = item.bundleIdentifier || item.localizedName;
          return id && !item.terminated ? [{ id, displayName: item.localizedName ?? undefined, isRunning: true }] : [];
        });
      const state = { apps, ...(method === 'getState' && { browsers: [] }) };
      if (emit !== false) this.output = structuredToolResult(state);
      return { value: method === 'getState' ? state : apps };
    }
    if (method === 'getApp') {
      const options = z.strictObject({ windowId: index.positive().optional() }).safeParse(b ?? {});
      if (!options.success) throw new Error('Use cua.getApp with an app name, path or bundle ID.');
      const result = await this.plugin.start(text.parse(a), launchIfNeeded, options.data.windowId);
      const data = unwrap(result);
      const bound = target.safeParse(data.target);
      if (!bound.success) {
        this.output = result;
        throw new Error(data.windows
          ? 'No unique usable window. Select a listed window with cua.getApp(name, { windowId }).'
          : 'No unique app. Use its path or bundle ID.');
      }
      checkState(data, bound.data);
      const window = windowInfo.parse(data.windowInfo);
      this.output = result;
      const app = this.bind(bound.data, window);
      this.baseline = { app, result };
      return { value: this.apps.push(app) - 1 };
    }

    const app = id === null ? undefined : this.apps[id];
    if (!app) throw new Error('Call cua.getApp first.');
    if (method === 'getAXState' || method === 'getScreenshot' || method === 'getAXStateAndScreenshot') {
      return this.read(app, method, a);
    }
    if (app.needsObservation) throw new RecoverableActionError('Inspect the window before continuing.', app);
    const submit = method === 'click' || (method === 'pressKey' && /(?:^|\+)\s*(return|enter|kp_enter)\s*$/i.test(text.parse(a)));
    if (app.edit && submit) {
      const current = await this.focused(app);
      if (current.index !== app.edit.index || !app.edit.matches(current.value ?? '')) {
        throw new RecoverableActionError('The focused field or value changed. Did not submit. Inspect the field and verify its full value with confirmEdit.', app);
      }
      app.edit = undefined;
    }
    switch (method) {
      case 'pressKey':
        z.strictObject({}).parse(b ?? {});
        return this.pressKey(app, text.parse(a), id!);
      case 'confirmEdit': {
        const expected = z.string().parse(b);
        const current = await this.focused(app);
        if (!app.edit || current.index !== app.edit.index || current.index !== String(index.parse(a)) || (current.value ?? '') !== expected) {
          throw new RecoverableActionError('The focused field or value does not match the requested edit.', app);
        }
        app.edit.matches = value => value === expected;
        return;
      }
      case 'paste':
      case 'typeText': {
        const value = text.parse(a);
        const selection = app.selection;
        if (method === 'typeText' && b != null) {
          const element = control(b);
          let before = '';
          if (typeof b === 'number') {
            const data = unwrap(await this.plugin.observe({ ...app.target, rootElementIndex: b, maxDepth: 0, disableDiff: true }));
            checkState(data, app.target);
            before = z.object({ index: z.literal(String(b)), value: z.string().nullish() }).parse(data.target).value ?? '';
          }
          await this.send(app, 'type_text', { text: value, ...element });
          const current = await this.focused(app);
          if (typeof b === 'number' && current.index !== String(b)) throw new Error('The target field lost focus.');
          app.edit = { index: current.index, matches: expectedEdit(before, value, selection?.matches(current) ? selection : undefined) };
        } else {
          const format = z.strictObject({ format: z.enum(['text','md','html']).optional() }).parse(b ?? {}).format ?? 'text';
          const current = await this.focused(app);
          if (selection && !selection.matches(current)) {
            throw new RecoverableActionError('The selected field does not have keyboard focus. No text sent.', app);
          }
          if (method === 'typeText') await this.send(app, 'type_text', { text: value });
          else await this.send(app, 'paste', { text: value, format });
          app.edit = { index: current.index, matches: expectedEdit(current.value ?? '', value, selection) };
        }
        app.selection = undefined;
        return;
      }
      case 'click': {
        const { clickCount = 1, mouseButton = 'left', physical = false, accessibilityScope } = z.strictObject({
          clickCount: index.min(1).max(3).optional(), mouseButton: z.enum(['left','middle','right']).optional(),
          physical: z.boolean().optional(), accessibilityScope: menu,
        }).parse(b ?? {});
        if (mouseButton !== 'left' && !physical) throw new Error('Right and middle clicks require explicit physical input.');
        if (Array.isArray(a)) {
          if (accessibilityScope || (!physical && clickCount !== 1)) throw new Error('Window targeting supports a single left click.');
          const mode = physical ? { physical, mouse_button: mouseButton, click_count: clickCount } : { window_targeted: true };
          return this.send(app, 'click', { ...position(app, a), ...mode });
        }
        return this.send(app, 'click', { ...control(a), click_count: clickCount, accessibilityScope,
          ...(physical && { physical, mouse_button: mouseButton }) });
      }
      case 'drag': {
        z.strictObject({ physical: z.literal(true) }).parse(c);
        const from = position(app, a), to = position(app, b);
        return this.send(app, 'drag', { from_x: from.x, from_y: from.y, to_x: to.x, to_y: to.y });
      }
      case 'focus': return this.send(app, 'focus_app', {});
      case 'dismiss': return this.send(app, 'dismiss', a == null ? {} : control(a));
      case 'performSecondaryAction': return this.send(app, 'perform_secondary_action', { ...control(a), action: text.parse(b) });
      case 'setValue': return this.send(app, 'set_value', { ...control(a), value: z.string().parse(b) });
      case 'selectOption': return this.send(app, 'select_option', { ...control(a), option: text.parse(b) });
      case 'setChecked': return this.setChecked(app, index.parse(a), z.boolean().parse(b));
      case 'selectText': {
        const { prefix, suffix, selectionType } = z.strictObject({ prefix: text.optional(), suffix: text.optional(),
          selectionType: z.enum(['text','cursor_before','cursor_after']).optional() }).parse(c ?? {});
        const result = await this.send(app, 'select_text', { ...control(a), text: text.parse(b), prefix, suffix, selection_type: selectionType });
        const range = z.object({ location: index.optional(), length: index.optional() }).parse(result);
        // A semantic selection returns the resolved AX frame but no stable index.
        const selected = z.object({ role: text, frame: bounds, value: z.string() }).safeParse(result?.target).data;
        app.selection = { ...range, matches: current => typeof a === 'number' ? current.index === String(a)
          : !!selected && current.role === selected.role && current.value === selected.value &&
            current.frame?.x === selected.frame.x && current.frame.y === selected.frame.y &&
            current.frame.width === selected.frame.width && current.frame.height === selected.frame.height };
        return;
      }
      case 'scroll':
        return this.send(app, 'scroll', { ...control(a), direction: z.enum(['up','down','left','right']).parse(b),
          pages: index.min(1).max(100).parse(c ?? 1) });
      default: throw new Error('Unsupported Computer Use action.');
    }
  }

  private async read(app: App, method: string, options: unknown) {
    const imageOnly = method === 'getScreenshot';
    const withImage = method !== 'getAXState';
    const { emit, ...params } = imageOnly ? screenshotOptions.parse(options ?? {}) : readOptions.parse(options ?? {});
    const menuBar = 'accessibilityScope' in params && !!params.accessibilityScope;
    if (menuBar && withImage) throw new Error('Menu observations are text only.');
    const screen = 'scope' in params && params.scope === 'screen';
    let result: CallToolResult;
    if ('scope' in params) {
      result = await this.plugin.command('screenshot', screen ? params : { ...app.target, ...params });
    } else {
      const { disableDiffing, ...read } = params;
      result = await this.plugin.observe({ ...(menuBar ? { pid: app.target.pid } : app.target), ...read,
        includeScreenshot: withImage, disableDiff: !!(disableDiffing || emit === false || app.needsFullState) });
    }
    const data = unwrap(result);
    const state = imageOnly ? undefined : checkState(data, app.target, menuBar);
    if (!menuBar && !screen) app.needsObservation = false;
    if (!imageOnly) {
      // Only a tree that survives as the final output can serve as the next diff baseline.
      app.needsFullState = true;
      this.baseline = emit === false || menuBar ? undefined : { app, result };
    }
    if (emit !== false) this.output = result;
    if (!withImage) return { value: state };
    const image = result.content.find(item => item.type === 'image');
    const shot = imageOnly ? data : data.screenshot;
    app.pixels = screen || !image ? undefined : mapping.safeParse(shot).data;
    return { value: imageOnly ? undefined : { state }, bytes: image && Uint8Array.from(Buffer.from(image.data, 'base64')).buffer };
  }

  private async send(app: App, command: Parameters<ComputerUsePlugin['command']>[0], params: Record<string, unknown>) {
    const result = await this.plugin.command(command, { ...app.target, ...params });
    this.output = result;
    if (result.isError && typeof result.structuredContent?.error === 'string') {
      // Revalidate the original binding by reading it once. Never repeat the input.
      const observation = await this.plugin.observe({ ...app.target, disableDiff: true });
      if (observation.structuredContent?.errorCode === 'session_expired') throw new Error(result.structuredContent.error);
      if (!observation.isError || result.structuredContent.errorCode === 'app_not_found') {
        checkState(observation.structuredContent ?? {}, app.target, false, result.structuredContent.error);
      }
      this.output = observation;
      throw new RecoverableActionError(result.structuredContent.error, app);
    }
    const action = unwrap(result);
    if (action.success !== true) throw new Error('Missing action acknowledgement. Inspect before continuing.');
    if (command === 'click' || command === 'press_key' || command === 'set_value') app.selection = undefined;
    const { success, method, action: name, verified, dispatchAttempted } = action;
    if (command === 'perform_secondary_action' && verified === false && action.axError != null) {
      app.needsObservation = true;
      app.pixels = undefined;
      this.output = structuredToolResult({ actionResult: { action: name, verified } });
      return;
    }
    this.output = structuredToolResult({ actionResult: { success, method, action: name, verified, dispatchAttempted }, actionDelivered: true });
    if (command === 'select_text') return action;
  }

  private bind(target: App['target'], window: App['window']): App {
    const existing = this.apps.find(a => a.target.pid === target.pid && a.target.window_id === target.window_id);
    const app = existing ?? { target, window };
    app.window = window;
    app.needsFullState = true;
    app.pixels = undefined;
    app.needsObservation = false;
    return app;
  }

  private async pressKey(app: App, key: string, id: number) {
    const shortcut = /^(?:super(?:_l|_r)?|cmd|command|meta)\s*\+\s*([nt])$/.exec(key.trim().toLowerCase())?.[1];
    const newWindow = shortcut === 'n';
    const newTab = shortcut === 't';
    if (newTab && !safeShortcut(app.window)) throw new Error('Tab shortcut requires a key window without sheets.');
    const before = newWindow ? await this.windows(app) : [];
    if (newWindow && !before.some(w => w.window_id === app.target.window_id)) throw new Error('The original window is no longer available.');
    await this.send(app, 'press_key', { key, ...(newTab && { require_key_window: true }) });
    if (!newWindow) return;
    const after = await this.windows(app, before.map(w => w.window_id));
    const added = after.filter(w => !w.is_desktop && !before.some(old => old.window_id === w.window_id));
    const [next] = added;
    if (added.length !== 1 || !safeShortcut(next) || after.filter(w => w.is_key).length !== 1) {
      throw new Error('Key sent. Could not identify a unique new key window. Do not repeat the shortcut.');
    }
    this.apps[id] = this.bind({ pid: app.target.pid, window_id: next.window_id }, next);
  }

  private async windows(app: App, previous?: number[]) {
    const data = unwrap(await this.plugin.windows(app.target.pid, previous));
    return z.array(windowInfo).parse(data.windows);
  }

  private async focused(app: App) {
    const data = unwrap(await this.plugin.observe({ ...app.target, includeDebug: true }));
    // Hidden reads advance the helper's diff baseline.
    if (this.baseline?.app === app) this.baseline = undefined;
    app.needsFullState = true;
    checkState(data, app.target);
    const focused = field.safeParse(data.focusedElement);
    if (!focused.success) throw new RecoverableActionError('No confirmed focused editable field. Inspect before continuing.', app);
    return focused.data;
  }

  private async setChecked(app: App, element: number, checked: boolean) {
    // A scoped read may precede an asynchronous state change. Never repeat the toggle.
    let clicked = false;
    for (const wait of [0, 0, 25, 50, 100, 200, 400]) {
      if (wait) await delay(wait);
      const data = unwrap(await this.plugin.observe({ ...app.target, rootElementIndex: element, maxDepth: 0, disableDiff: true }));
      const line = checkState(data, app.target).split('\n').find(s => s.trimStart().startsWith(element + ' '));
      if (!line || !/\bvalue=(on|off)\b/.test(line)) throw new Error('Cannot determine checked state.');
      if (/\bvalue=on\b/.test(line) === checked) return;
      if (!checked && /\bradio button\b/.test(line)) throw new Error('Select another radio button instead.');
      if (!clicked) {
        await this.send(app, 'click', { element_index: element });
        clicked = true;
      }
    }
    throw new Error('Checked state did not change.');
  }
}
