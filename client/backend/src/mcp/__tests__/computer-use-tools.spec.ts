import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createComputerUseToolModuleProvider, type ComputerUseClient } from '../computer-use-tools';

describe('Computer Use native adapter', () => {
  const app = { localizedName: 'Editor', pid: 42, bundleIdentifier: 'org.example.Editor' };
  const window = { window_id: 7, is_key: true, is_minimized: false, has_sheet: false };
  const state = { app, window_id: 7, text: 'Editor' };
  const shot = { window: { bounds: { x: -100, y: 70, width: 600, height: 400 } },
    image: { dataBase64: 'AQI=', scaleFactor: 2, mimeType: 'image/jpeg' } };
  const target = { pid: 42, window_id: 7 };
  const ok = { success: true };
  const execute = vi.fn<ComputerUseClient['execute']>();
  const commands = () => execute.mock.calls.map(([input]) => input.command);
  const reply = (...results: unknown[]) => {
    for (const result of results) execute.mockResolvedValueOnce({ ok: true, result });
  };
  const bind = () => reply({ apps: [app] }, { app, windows: [window] }, state);
  let turn: AbortController;
  let run: (code: string, launchIfNeeded?: boolean, signal?: AbortSignal) => Promise<CallToolResult>;

  beforeEach(() => {
    turn = new AbortController();
    execute.mockReset();
    const plugin = createComputerUseToolModuleProvider({ execute, stop: vi.fn().mockResolvedValue({ stopped: true }) }).createTurn(turn.signal);
    plugin.register({ registerTool(name: string, _: unknown, handler: (args: object, extra: { signal: AbortSignal }) => Promise<CallToolResult>) {
      if (name === 'cujs') run = (code, launchIfNeeded, signal = new AbortController().signal) => handler({ code, launchIfNeeded, title: 'Testing' }, { signal });
    } } as unknown as McpServer);
  });
  afterEach(() => turn.abort());

  it('stops queued input on request cancellation even while the turn stays active', async () => {
    bind();
    const request = new AbortController();
    execute.mockImplementationOnce(async () => {
      request.abort();
      return { ok: true, result: ok };
    });
    reply(ok);
    const result = await run("let a=await cua.getApp('Editor'); await a.click(3); await a.pressKey('Return')", false, request.signal);
    expect(commands().slice(3)).toStrictEqual(['click']);
    expect(result.isError).toBe(true);
    expect(turn.signal.aborted).toBe(false);
  });

  it('never sends a diff against an overwritten tree, even across aliases or screenshots', async () => {
    bind();
    execute.mockImplementation(async ({ command, arguments: args }) => ({
      ok: true,
      result: command === 'screenshot' ? shot : { ...state, text: args.disableDiff ? 'Full' : 'Diff' },
    }));
    const last = async (code: string) => (await run(code)).content.at(-1);
    expect(await last("let a=await cua.getApp('Editor'); await a.getAXState()")).toStrictEqual({ type: 'text', text: 'Full' });
    expect(await last('await a.getAXState()')).toStrictEqual({ type: 'text', text: 'Diff' });
    bind();
    await run("let b=await cua.getApp('Editor'); await a.getAXState(); await b.getScreenshot()");
    expect(await last('await b.getAXState()')).toStrictEqual({ type: 'text', text: 'Full' });
  });

  it('recovers missing window revisions across scoped reads and other owners without replaying input', async () => {
    const full = (stateRevision: number, text: string) => ({ ...state, stateKind: 'full', stateRevision, text });
    const diff = (baseRevision: number) => ({ ...state, stateKind: 'diff', baseRevision, stateRevision: baseRevision + 1, text: 'No changes' });
    reply({ apps: [app] }, { app, windows: [window] }, full(1, 'Original'));
    await run("let a=await cua.getApp('Editor')");
    // Another owner of the helper received revision 2.
    reply(ok, diff(2), full(4, 'Updated'));
    const result = await run('await a.click(3); await a.getAXState()');
    expect(result.content).toStrictEqual([{ type: 'text', text: 'Updated' }]);
    expect(commands().slice(3)).toStrictEqual(['click', 'get_app_state', 'get_app_state']);
    expect(execute.mock.calls.at(-1)?.[0].arguments.disableDiff).toBe(true);

    reply(full(5, 'Hidden'), full(6, 'Control'), full(7, 'Window'), diff(7));
    await run('await a.getAXState({emit:false}); await a.getAXState({rootElementIndex:3})');
    await run('await a.getAXState()');
    expect(execute.mock.calls.at(-1)?.[0].arguments.disableDiff).toBe(true);
    expect((await run('await a.getAXState()')).content).toStrictEqual([{ type: 'text', text: 'No changes' }]);
    expect(execute.mock.calls.at(-1)?.[0].arguments.disableDiff).toBe(false);
  });

  const focused = (value: string, index = '3') => ({
    ...state,
    focusedElement: { role: 'AXTextField', focused: true, settable: true, index, value },
  });

  it.each(['paste', 'typeText'])('stops %s before it reaches a different field after selection', async method => {
    bind();
    reply({ ...ok, location: 0, length: 3 }, focused('Old'), ok);
    const result = await run(`let a=await cua.getApp('Editor'); await a.selectText(9,'Old'); await a.${method}('New')`);
    expect(result.structuredContent).toMatchObject({ bindingsReset: false });
    expect(commands().slice(3)).toStrictEqual(['select_text', 'get_app_state']);
  });

  it('keeps field identity across caret motion but allows a different explicit typing target', async () => {
    bind();
    const selection = { ...ok, location: 0, length: 3 };
    reply(selection, focused('Old'));
    const blocked = await run("let a=await cua.getApp('Editor'); await a.selectText(9,'Old'); await a.pressKey('Left')");
    expect(blocked.structuredContent).toMatchObject({ bindingsReset: false });
    reply(focused('Old'));
    expect((await run("await a.typeText('New',9)")).structuredContent).toMatchObject({ bindingsReset: false });
    expect(commands()).not.toContain('type_text');
    expect(commands()).not.toContain('press_key');
    reply(focused('Old', '9'), ok, focused('Old'));
    expect((await run("await a.pressKey('Left'); await a.paste('New')")).structuredContent).toMatchObject({ bindingsReset: false });
    expect(commands()).not.toContain('paste');
    reply({ ...state, target: { index: '3', value: '' } }, ok, focused('Other'));
    expect((await run("await a.typeText('Other',3)")).isError).toBe(false);
  });

  it('keeps a selector-based selection tied to its resolved field for the next paste', async () => {
    bind();
    const frame = { x: 1, y: 1, width: 40, height: 10 };
    reply(
      { ...ok, location: 0, length: 3, target: { role: 'AXTextField', value: 'Old', frame } },
      { ...state, focusedElement: { ...focused('Old').focusedElement, frame } },
      ok,
      focused('New'),
      ok,
    );
    const result = await run(`
      let a = await cua.getApp('Editor')
      await a.selectText({title:'Name'}, 'Old')
      await a.paste('New')
      await a.pressKey('Return')`);
    expect(result.isError).toBe(false);
    expect(commands().slice(3)).toStrictEqual(['select_text', 'get_app_state', 'paste', 'get_app_state', 'press_key']);
  });

  it('checks where deletion, cut and replacement keys will land after selecting text', async () => {
    bind();
    reply({ ...ok, location: 0, length: 3 });
    execute.mockImplementation(async ({ command }) => ({ ok: true, result: command === 'get_app_state' ? focused('Other') : ok }));
    await run("let a=await cua.getApp('Editor'); await a.selectText(9,'Old')");
    for (const key of ['BackSpace', 'super+x', 'z']) {
      expect((await run(`await a.pressKey('${key}')`)).structuredContent).toMatchObject({ bindingsReset: false });
    }
    expect(commands()).not.toContain('press_key');
    reply(focused('Old', '9'), ok);
    expect((await run("await a.pressKey('BackSpace')")).isError).toBe(false);
    expect(execute.mock.calls.at(-1)?.[0].arguments.key).toBe('BackSpace');
  });

  it('allows Tab traversal after a verified edit and stops reverse traversal on a mismatch', async () => {
    bind();
    let active = '3', value = '';
    execute.mockImplementation(async ({ command }) => {
      if (command === 'type_text') value = 'Alice';
      if (command === 'press_key') { active = '4'; value = ''; }
      if (command === 'paste') value = 'Smit';
      return { ok: true, result: command === 'get_app_state' ? focused(value, active) : ok };
    });
    const result = await run(`
      let a=await cua.getApp('Editor')
      await a.typeText('Alice')
      await a.pressKey('Tab')
      await a.paste('Smith')
      await a.pressKey('Shift_L + Tab')`);
    expect(result.structuredContent).toMatchObject({ bindingsReset: false });
    expect(commands().slice(3)).toStrictEqual([
      'get_app_state', 'type_text', 'get_app_state', 'press_key', 'get_app_state', 'paste', 'get_app_state',
    ]);
    value = 'Smith';
    expect((await run("await a.pressKey('shift+Tab')")).isError).toBe(false);
    expect(commands().slice(-2)).toStrictEqual(['get_app_state', 'press_key']);
  });

  it('never sends implicit Return keys through typeText and preserves literal multiline paste', async () => {
    bind();
    execute.mockImplementation(async ({ command }) => ({ ok: true, result: command === 'get_app_state' ? focused('') : ok }));
    await run("let a=await cua.getApp('Editor')");
    for (const input of ["'hello\\n'", "'hello\\rworld',3"]) {
      const blocked = await run(`await a.typeText(${input})`);
      expect(blocked.structuredContent).toMatchObject({ bindingsReset: false, error: expect.stringContaining('paste') });
    }
    expect(commands().slice(3)).toStrictEqual([]);
    reply(focused(''), ok, focused('hello\nworld'), ok);
    expect((await run("await a.paste('hello\\nworld'); await a.pressKey('Return')")).isError).toBe(false);
    expect(execute.mock.calls.at(-3)?.[0].arguments.text).toBe('hello\nworld');
    expect(commands().slice(3)).toStrictEqual(['get_app_state', 'paste', 'get_app_state', 'press_key']);
  });

  it('verifies partial replacements and repeated paste at the caret without suppressing input', async () => {
    bind();
    reply({ ...ok, location: 2, length: 3 }, focused('a cat!'), ok, focused('a dog!'), ok);
    expect(
      (await run("let a=await cua.getApp('Editor'); await a.selectText(3,'cat'); await a.paste('dog'); await a.click(7)")).isError,
    ).toBe(false);
    expect(commands().slice(3)).toStrictEqual(['select_text', 'get_app_state', 'paste', 'get_app_state', 'click']);
    reply(focused('foo'), ok, focused('foofoo'), ok);
    expect((await run("await a.paste('foo'); await a.pressKey('Return')")).isError).toBe(false);
    expect(commands().slice(-4)).toStrictEqual(['get_app_state', 'paste', 'get_app_state', 'press_key']);
  });

  it.each(['typeText', 'paste'])('allows Return after %s replaces a prefilled value with itself', async method => {
    bind();
    reply(focused('same'), ok, focused('same'), ok);
    const result = await run(`let a=await cua.getApp('Editor'); await a.${method}('same'); await a.pressKey('Return')`);
    expect(result.isError).toBe(false);
    expect(execute.mock.calls.at(-1)?.[0]).toMatchObject({ command: 'press_key', arguments: { key: 'Return' } });
  });

  it('checks insertion context and supports explicit verification for formatted edits', async () => {
    bind();
    reply(focused('foo'), ok, focused('foobar'), ok);
    expect((await run("let a=await cua.getApp('Editor'); await a.typeText('bar'); await a.pressKey('Return')")).isError).toBe(false);
    reply(focused('a'), ok, focused('aba'), ok);
    expect((await run("await a.typeText('ab'); await a.pressKey('Return')")).isError).toBe(false);
    reply(focused(''), ok, focused('rich'));
    expect((await run("await a.paste('<b>rich</b>',{format:'html'}); await a.pressKey('Return')")).isError).toBe(true);
    reply(state, focused('rich'), state);
    await run("await a.getAXState(); await a.confirmEdit(3,'rich')");
    await run('await a.getAXState()');
    expect(execute.mock.calls.at(-1)?.[0].arguments.disableDiff).toBe(true);
    reply(focused('rich'), focused('rich'), ok);
    expect((await run("await a.confirmEdit(3,'rich'); await a.pressKey('Return')")).isError).toBe(false);
    expect(commands().slice(-3)).toStrictEqual(['get_app_state', 'get_app_state', 'press_key']);
  });

  it('blocks a corrupted prefix across writes and permits deliberate replacement and verified appends', async () => {
    bind();
    reply(focused(''), ok, focused('bad'));
    const blocked = await run("let a=await cua.getApp('Editor'); await a.typeText('good'); await a.paste('!')");
    expect(blocked.structuredContent).toMatchObject({ bindingsReset: false });
    expect(commands()).not.toContain('paste');
    reply(focused('bad'), focused('bad'));
    expect((await run("await a.pressKey('Return')")).isError).toBe(true);
    expect((await run("await a.typeText('!')")).isError).toBe(true);
    expect(commands().filter(c => c === 'type_text')).toHaveLength(1);
    reply({ ...ok, location: 0, length: 3 }, focused('bad'), ok, focused('good'), ok, focused('good!'), ok);
    const corrected = await run("await a.selectText(3,'bad'); await a.paste('good'); await a.typeText('!'); await a.pressKey('Return')");
    expect(corrected.isError).toBe(false);
    expect(commands().filter(c => c === 'press_key')).toHaveLength(1);
  });

  it('protects an indexed write when its focus read is inconclusive', async () => {
    bind();
    reply({ ...state, target: { index: '3', value: '' } }, ok, state);
    const typed = await run("let a=await cua.getApp('Editor'); await a.typeText('good',3)");
    expect(typed.structuredContent).toMatchObject({ bindingsReset: false });
    reply(focused('bad'));
    expect((await run("await a.pressKey('Return')")).structuredContent).toMatchObject({ bindingsReset: false });
    expect(commands()).not.toContain('press_key');
  });

  it('checks pending edits for native confirm and press but leaves other actions available', async () => {
    bind();
    reply(focused(''), ok, focused('bad'));
    expect((await run("let a=await cua.getApp('Editor'); await a.paste('good'); await a.pressKey('Return')")).isError).toBe(true);
    for (const action of ["performSecondaryAction(3,'confirm')", "performSecondaryAction(3,'AXConfirm')",
      "performSecondaryAction(7,'press')", "performSecondaryAction(7,'AXPress')"]) {
      reply(focused('bad'));
      expect((await run('await a.' + action)).structuredContent).toMatchObject({ bindingsReset: false });
    }
    expect(commands()).not.toContain('press_key');
    expect(commands()).not.toContain('perform_secondary_action');
    reply(ok, focused('good'), ok);
    expect((await run("await a.performSecondaryAction(7,'increment'); await a.performSecondaryAction(3,'confirm')")).isError).toBe(false);
    expect(commands().slice(-3)).toStrictEqual(['perform_secondary_action', 'get_app_state', 'perform_secondary_action']);
  });

  it('checks the full requested setValue text before submit while allowing normalized sliders', async () => {
    bind();
    reply({ ...ok, target: { role: 'AXTextField', value: '123' }, value: '123' }, focused('123'));
    const blocked = await run("let a=await cua.getApp('Editor'); await a.setValue(3,'1234'); await a.pressKey('Return')");
    expect(blocked.structuredContent).toMatchObject({ bindingsReset: false });
    expect(commands()).not.toContain('press_key');
    reply({ ...ok, target: { role: 'AXTextField', value: '1234' } }, { ...state, target: focused('1234').focusedElement }, ok,
      { ...ok, target: { role: 'AXSlider', value: '2' } }, ok);
    expect((await run("await a.setValue(3,'1234'); await a.click(7); await a.setValue(9,'2.0'); await a.click(7)")).isError).toBe(false);
    expect(commands().slice(-5)).toStrictEqual(['set_value', 'get_app_state', 'click', 'set_value', 'click']);
  });

  it('checks an unfocused field before switching setValue targets and accepts a full correction', async () => {
    bind();
    const values = new Map<number, string>();
    execute.mockImplementation(async ({ command, arguments: args }) => {
      const id = Number(args.element_index ?? args.rootElementIndex ?? 3);
      if (command === 'set_value') values.set(id, String(args.value).slice(0, 5));
      const target = { index: String(id), role: 'AXTextField', value: values.get(id), focused: id === 3 };
      return { ok: true, result: command === 'get_app_state' ? { ...focused(values.get(3) ?? ''), target } : { ...ok, target } };
    });
    const blocked = await run(`
      let a=await cua.getApp('Editor')
      await a.setValue(4, 'Alexander')
      await a.setValue(3, 'Smith')
      await a.click(7)`);
    expect(blocked.structuredContent).toMatchObject({ bindingsReset: false });
    expect(commands().slice(3)).toStrictEqual(['set_value', 'get_app_state']);
    expect(execute.mock.calls.at(-1)?.[0].arguments.rootElementIndex).toBe(4);
    expect((await run("await a.setValue(4,'Alex'); await a.setValue(3,'Smith'); await a.click(7)")).isError).toBe(false);
    expect(commands().slice(-5)).toStrictEqual(['set_value', 'get_app_state', 'set_value', 'get_app_state', 'click']);

    // AX writes leave keyboard focus on field 3 even when field 4 is written last.
    const saved = await run("await a.setValue(3,'Alice'); await a.setValue(4,'Smith'); await a.click(7)");
    expect(saved.isError).toBe(false);
    expect(execute.mock.calls.at(-2)?.[0].arguments).toMatchObject({ ...target, rootElementIndex: 4 });
    expect(execute.mock.calls.at(-1)?.[0]).toMatchObject({ command: 'click', arguments: { ...target, element_index: 7 } });
  });

  it('rechecks an unfocused setValue after explicit confirmation and keeps Return focus-bound', async () => {
    bind();
    const read = (value: string) => ({ ...state, target: { index: '4', role: 'AXTextField', value, focused: false } });
    reply({ ...ok, target: read('1,000').target }, read('1,000'));
    const confirmed = await run("let a=await cua.getApp('Editor'); await a.setValue(4,'1000'); await a.confirmEdit(4,'1,000')");
    expect(confirmed.isError).toBe(false);
    reply(focused('1,000', '3'), read('999'), read('1,000'), ok);
    expect((await run("await a.pressKey('Return')")).structuredContent).toMatchObject({ bindingsReset: false });
    expect((await run('await a.click(7)')).structuredContent).toMatchObject({ bindingsReset: false });
    expect((await run('await a.click(7)')).isError).toBe(false);
    expect(commands().slice(3)).toStrictEqual(['set_value', 'get_app_state', 'get_app_state', 'get_app_state', 'get_app_state', 'click']);
  });

  it('distinguishes an acknowledged clear from an unreadable indexed value', async () => {
    bind();
    const empty = { role: 'AXTextField', settable: true, focused: false };
    const read = { ...state, target: { ...empty, index: '4' } };
    reply({ ...ok, value: null, target: empty }, read, { ...ok, value: '', target: empty }, read, ok);
    const clear = "await a.setValue(4,''); await a.click(7)";
    expect((await run("let a=await cua.getApp('Editor'); " + clear)).structuredContent).toMatchObject({ bindingsReset: false });
    expect((await run(clear)).isError).toBe(false);
    expect(commands().filter(c => c === 'click')).toHaveLength(1);
  });

  it.each(['paste', 'typeText'])('still requires keyboard focus to confirm or click after %s', async method => {
    bind();
    const changed = { ...focused('Smith', '4'), target: focused('Smith').focusedElement };
    reply(focused(''), ok, changed, changed);
    await run(`let a=await cua.getApp('Editor'); await a.${method}('Smith')`);
    expect((await run("await a.confirmEdit(3,'Smith')")).structuredContent).toMatchObject({ bindingsReset: false });
    expect((await run('await a.click(7)')).structuredContent).toMatchObject({ bindingsReset: false });
    expect(commands()).not.toContain('click');
  });

  it('checks the previous target value when typing into an indexed control', async () => {
    bind();
    reply({ ...state, target: { index: '3', value: 'foo' } }, ok, focused('foobar'), focused('foobar'), ok);
    expect((await run("let a=await cua.getApp('Editor'); await a.typeText('bar',3); await a.pressKey('Return')")).isError).toBe(false);
    expect(commands().slice(3)).toStrictEqual(['get_app_state', 'type_text', 'get_app_state', 'get_app_state', 'press_key']);
    reply(focused(''), ok, focused('a'), ok, focused('ab'), focused('ab'), ok);
    const appended = await run("await a.paste('a'); await a.typeText('b', 3); await a.pressKey('Return')");
    expect(appended.isError).toBe(false);
    expect(commands().slice(-7)).toStrictEqual(['get_app_state', 'paste', 'get_app_state', 'type_text', 'get_app_state', 'get_app_state', 'press_key']);
  });

  it('keeps the guard through navigation, modified submit keys and rebinding the same window', async () => {
    bind();
    reply(focused(''), ok, ok, focused('wrong'));
    const blocked = await run(
      "let a=await cua.getApp('Editor'); await a.typeText('expected'); await a.pressKey('Left'); await a.pressKey('Return')",
    );
    expect(blocked.structuredContent).toMatchObject({ bindingsReset: false });
    for (const key of [' Return ', 'super+Return', 'ctrl + Enter']) {
      bind();
      reply(focused('wrong'));
      expect((await run(`await (await cua.getApp('Editor')).pressKey('${key}')`)).structuredContent).toMatchObject({
        bindingsReset: false,
      });
    }
    expect(commands().filter(c => c === 'press_key')).toHaveLength(1);
    reply(focused('expected'), ok);
    expect((await run("await a.pressKey('super+Return')")).isError).toBe(false);
    expect(commands().slice(-2)).toStrictEqual(['get_app_state', 'press_key']);
  });

  it('keeps edits on the original window across Cmd+N and script resets but expires them with the helper', async () => {
    bind();
    reply(focused(''), ok, focused('bad'));
    expect((await run("let a=await cua.getApp('Editor'); await a.paste('good'); await a.pressKey('Return')")).isError).toBe(true);
    reply({ app, windows: [window] }, ok, { app, windows: [{ ...window, is_key: false }, { ...window, window_id: 8 }] }, ok);
    expect((await run("await a.pressKey('cmd+n'); await a.pressKey('Return')")).isError).toBe(false);
    for (const name of ['original', 'rebound']) {
      bind();
      reply(focused('bad'));
      const result = await run(`let ${name}=await cua.getApp('Editor'); await ${name}.pressKey('Return')`);
      expect(result.structuredContent).toMatchObject({ bindingsReset: false });
      if (name === 'original') {
        reply({ apps: [] });
        expect((await run("await cua.getApp('Missing')")).structuredContent).toMatchObject({ bindingsReset: true });
      }
    }
    expect(commands().filter(c => c === 'press_key')).toHaveLength(2);
    execute.mockResolvedValueOnce({ ok: false, errorCode: 'session_expired', error: 'Session expired' });
    expect((await run('await rebound.getAXState()')).isError).toBe(true);
    bind();
    reply(ok);
    expect((await run("await (await cua.getApp('Editor')).pressKey('Return')")).isError).toBe(false);
  });

  it('binds only the unique live copy at an explicit path when builds share a bundle ID', async () => {
    const path = '/Builds/Editor.app';
    const other = { ...app, pid: 43 };
    for (const duplicate of [false, true]) {
      reply({ apps: [other, app] }, { apps: [{ path, bundleIdentifier: app.bundleIdentifier }] },
        { app: { ...other, path: duplicate ? path : '/Applications/Editor.app' }, windows: [window] },
        { app: { ...app, path }, windows: [window] });
      if (!duplicate) reply(state);
      const result = await run("await cua.getApp('/Builds/Editor.app')", true);
      expect(result.isError).toBe(duplicate);
    }
    expect(execute.mock.calls.filter(([input]) => input.command === 'get_app_state').map(([input]) => input.arguments.pid)).toStrictEqual([42]);
    expect(commands()).not.toContain('launch_app');
  });

  it('uses Launch Services for a bundle outside the catalog only on explicit launch', async () => {
    const path = '/Builds/Editor.app';
    reply({ apps: [] }, { apps: [{ ...app, path }] }, { app }, { app, windows: [window] }, state);
    expect((await run("await cua.getApp('org.example.Editor')", true)).isError).toBe(false);
    expect(execute.mock.calls[1][0]).toStrictEqual({ command: 'find_apps', arguments: { bundleIdentifier: app.bundleIdentifier } });
    expect(execute.mock.calls[2][0].arguments).toStrictEqual({ path, activate: false });
  });

  it('still finds exact display names containing dots when bundle lookup misses', async () => {
    const named = { ...app, localizedName: 'Example.app' };
    reply(
      { apps: [] },
      { apps: [] },
      { apps: [{ ...named, path: '/Applications/Example.app' }] },
      { app: named },
      { app: named, windows: [window] },
      state,
    );
    expect((await run("await cua.getApp('Example.app')", true)).isError).toBe(false);
    expect(execute.mock.calls[2][0].arguments).toStrictEqual({ query: 'Example.app' });
  });

  it('discards the binding if the helper expires during uncertain delivery recovery', async () => {
    bind();
    execute
      .mockResolvedValueOnce({ ok: false, errorCode: 'input_delivery_uncertain', error: 'Unknown delivery' })
      .mockResolvedValueOnce({ ok: false, errorCode: 'session_expired', error: 'Select again' });
    const result = await run("let a=await cua.getApp('Editor'); await a.click(3)");
    expect(result.structuredContent).toMatchObject({ bindingsReset: true, error: expect.stringContaining('input_delivery_uncertain') });
    await run('await a.pressKey("Return")');
    expect(commands()).not.toContain('press_key');
  });

  it('expires choices and live bindings when a replacement helper reuses a window ID', async () => {
    let sessionId = 'original';
    const list = [window, { ...window, window_id: 8, is_key: false }];
    execute.mockImplementation(async input => {
      if (input.sessionId && input.sessionId !== sessionId) {
        return { ok: false, errorCode: 'session_expired', error: 'Select the window again.' };
      }
      const result =
        input.command === 'list_apps'
          ? { apps: [app] }
          : input.command === 'list_windows'
            ? { app, windows: list }
            : input.command === 'get_app_state'
              ? state
              : ok;
      return { ok: true, result, sessionId };
    });
    const choose = "let a=await cua.getApp('Editor',{windowId:7})";
    expect((await run("await cua.getApp('Editor')")).structuredContent?.windows).toStrictEqual(list);
    sessionId = 'replacement';
    expect((await run(choose + "; await a.pressKey('super+s')")).isError).toBe(true);
    expect(commands()).not.toContain('get_app_state');
    expect((await run(choose)).structuredContent?.windows).toStrictEqual(list);
    expect((await run(choose)).isError).toBe(false);
    sessionId = 'third';
    expect((await run("await a.click(3); await a.pressKey('Return')")).isError).toBe(true);
    expect(commands()).not.toContain('press_key');
  });

  it('never launches implicitly and waits for one background window only on explicit launch', async () => {
    reply({ apps: [] });
    expect((await run("await cua.getApp('Editor')")).isError).toBe(true);
    expect(commands()).toEqual(['list_apps']);
    const path = '/Applications/Editor.app';
    reply({ apps: [] }, { apps: [ { localizedName: 'Editor Pro' }, { ...app, path } ] }, { app },
      { app, windows: [] }, { app, windows: [window] }, state);
    expect((await run("await cua.getApp('Editor')", true)).content.at(-1)).toEqual({ type: 'text', text: 'Editor' });
    expect(commands().slice(1)).toEqual(['list_apps','find_apps','launch_app','list_windows','list_windows','get_app_state']);
    expect(execute.mock.calls[3][0].arguments).toEqual({ path, activate: false });
    expect(execute.mock.calls.at(-1)?.[0].arguments).toMatchObject({ ...target, disableDiff: true });
  });

  it('never guesses between installations or windows and refuses a minimized or stale target', async () => {
    expect((await run("await cua.getApp('Editor',{pid:42})")).isError).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    reply({ apps: [] }, { apps: [{ ...app, path: '/One' }, { ...app, path: '/Two' }] });
    expect((await run("await cua.getApp('Editor')", true)).isError).toBe(true);
    const other = { ...window, is_key: false, window_id: 8 };
    for (const windows of [[window, other], [{ ...window, is_minimized: true }]]) {
      reply({ apps: [app] }, { app, windows });
      const choices = await run("await cua.getApp('Editor')");
      expect(choices.structuredContent).toMatchObject({ windows });
      expect(JSON.stringify(choices)).not.toMatch(/pid/i);
    }
    reply({ apps: [app] }, { app, windows: [other] });
    expect((await run("await cua.getApp('Editor',{windowId:7})")).isError).toBe(true);
    expect(commands()).not.toContain('launch_app');
    expect(commands()).not.toContain('get_app_state');
    reply({ apps: [app] }, { app, windows: [window, other] }, state);
    expect((await run("await cua.getApp('org.example.Editor',{windowId:7})")).isError).toBe(false);
    expect(execute.mock.calls.at(-1)?.[0].arguments).toMatchObject(target);
  });

  it('keeps native identity private in the app state, script and action result', async () => {
    const header = 'App=/Editor.app (bundleID org.example.Editor, pid 42)';
    const visible = '1 text field value="pid 123"';
    const read = { ...state, text: header + '\n' + visible };
    const desktop = { ...window, is_desktop: true, window_id: 1, is_key: false };
    reply({ apps: [app] }, { app, windows: [desktop, window] }, read, read);
    const first = await run("let app = await cua.getApp('Editor')");
    expect(first.content.at(-1)).toMatchObject({ text: expect.stringContaining(visible) });
    expect(JSON.stringify(first)).not.toContain('pid 42');
    const next = await run("if ((await app.getAXState()).includes('pid 42')) throw Error('internal header')");
    expect(next.isError).toBe(false);
    expect(next.content.at(-1)).toEqual(first.content.at(-1));
    reply({ ...ok, dispatchPID: 42, target: { pid: 42 }, verified: false });
    const action = await run("await app.click(7)");
    expect(action.structuredContent).toMatchObject({ actionResult: { verified: false } });
    expect(JSON.stringify(action)).not.toMatch(/pid/i);
    expect(execute.mock.calls.at(-1)?.[0].arguments).toMatchObject(target);
  });

  it('checks a lost app once on the same window and never replays input or switches processes', async () => {
    const missing = { ok: false, errorCode: 'app_not_found', error: 'No running application has pid 42. Refresh app state and use its current pid.' };
    bind();
    execute.mockResolvedValueOnce(missing);
    reply({ ...state, text: 'Still here' }, state);
    const lost = await run("let app = await cua.getApp('Editor'); await app.click(1); await app.pressKey('Return')");
    expect(lost).toMatchObject({ isError: true, structuredContent: { bindingsReset: false, text: 'Still here' } });
    expect(JSON.stringify(lost)).not.toMatch(/pid/i);
    expect((await run('await app.getAXState()')).isError).toBe(false);
    execute.mockResolvedValueOnce(missing);
    reply({ ...state, app: { ...app, pid: 43 }, text: 'Other process' });
    const gone = await run('await app.click(2)');
    expect(gone).toMatchObject({ isError: true, structuredContent: { bindingsReset: true } });
    expect(JSON.stringify(gone)).not.toMatch(/pid|Other process/i);
    expect(commands().slice(3)).toEqual(['click', 'get_app_state', 'get_app_state', 'click', 'get_app_state']);
    for (const [request] of execute.mock.calls.slice(3)) expect(request.arguments).toMatchObject(target);
  });

  it('lets an unverified secondary action reach the next observation without replay or blind follow-up input', async () => {
    bind();
    const posted = { ...ok, action: 'AXOpen', verified: false, axError: -25205, target: { pid: 42 } };
    reply(posted, { ...state, text: 'Opened' });
    const observed = await run("let app = await cua.getApp('Editor'); await app.performSecondaryAction(1,'open'); await app.getAXState()");
    expect(observed.content.at(-1)).toEqual({ type:'text', text:'Opened' });
    bind();
    reply({ ...posted, axError: -25204 }, ok);
    const result = await run(`
      let alias = await cua.getApp('org.example.Editor')
      await app.performSecondaryAction(2, 'open')
      await alias.click(3)`);
    expect(result).toMatchObject({ isError: true, structuredContent: { bindingsReset: false, actionResult: { verified: false } } });
    expect(JSON.stringify(result)).not.toMatch(/pid|axError|-25204/i);
    expect(result.structuredContent).not.toHaveProperty('actionDelivered');
    expect(commands().slice(3)).toEqual(['perform_secondary_action', 'get_app_state',
      'list_apps', 'list_windows', 'get_app_state', 'perform_secondary_action']);
  });

  it('reports denied access without a second launch or any action', async () => {
    reply({ apps: [] }, { apps: [{ ...app, path: '/Applications/Editor.app' }] }, { app });
    execute.mockResolvedValueOnce({ ok: false, errorCode: 'accessibility_not_granted', error: 'Access denied' });
    const result = await run("const a = await cua.getApp('Editor'); await a.click(1)", true);
    expect(result).toMatchObject({ isError: true, content: [{text:'accessibility_not_granted: Access denied'}] });
    expect(commands()).toEqual(['list_apps','find_apps','launch_app','list_windows']);
  });

  it('requires a key window without sheets before a tab shortcut and verifies again at dispatch', async () => {
    for (const [key, change] of [
      ['super+t', { is_key: false }], ['super_r+t', { has_sheet: true }], ['cmd + t', { has_sheet: undefined }],
    ] as const) {
      const list = { app, windows: [{ ...window, ...change }] };
      reply({ apps: [app] }, list, state, list);
      expect((await run(`let a = await cua.getApp('Editor'); await a.pressKey('${key}')`)).isError).toBe(true);
    }
    expect(commands()).not.toContain('press_key');
    bind();
    reply(ok, { ...state, text: 'Address field' });
    expect((await run("let a = await cua.getApp('Editor'); await a.pressKey('super+t'); await a.getAXState()")).content.at(-1))
      .toEqual({ type: 'text', text: 'Address field' });
    expect(execute.mock.calls.at(-2)?.[0].arguments).toEqual({ ...target, key: 'super+t', require_key_window: true });
  });

  it('refreshes tab eligibility after focus and sends exactly one guarded shortcut to the same window', async () => {
    reply({ apps: [app] }, { app, windows: [{ ...window, is_key: false }] }, state, ok, { app, windows: [window] }, ok);
    const result = await run("let a=await cua.getApp('Editor'); await a.focus(); await a.pressKey('cmd+t')");
    expect(result.isError).toBe(false);
    expect(commands().slice(3)).toStrictEqual(['focus_app', 'list_windows', 'press_key']);
    expect(execute.mock.calls.at(-1)?.[0].arguments).toStrictEqual({ ...target, key: 'cmd+t', require_key_window: true });
  });

  it('returns image bytes only in MCP image content and maps original pixels to window points', async () => {
    bind();
    reply(shot, { ...ok, dispatchAttempted: true, verified: false, method: 'window_targeted' });
    const result = await run("let a = await cua.getApp('Editor'); await a.getScreenshot({imageFormat:'jpeg',maxImageWidth:800})");
    expect(result.content).toContainEqual({ type:'image', data:'AQI=', mimeType:'image/jpeg' });
    expect(result.structuredContent).toBeUndefined();
    expect(execute.mock.calls.at(-1)?.[0]).toMatchObject({ command: 'screenshot', arguments: { ...target, imageFormat: 'jpeg', maxImageWidth: 800 } });
    expect((await run('await a.click([50,10])')).structuredContent).toMatchObject({
      actionResult: { dispatchAttempted: true, verified: false }, actionDelivered: true });
    expect(execute.mock.calls.at(-1)?.[0].arguments).toEqual({ ...target, x: -75, y: 75, window_targeted: true });
  });

  it('delivers AX text and an image together without a structured result shadowing the image', async () => {
    bind();
    reply({ ...state, screenshot: shot });
    const result = await run("let a = await cua.getApp('Editor'); await a.getAXStateAndScreenshot()");
    expect(result.structuredContent).toBeUndefined();
    expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('cua.getApp') },
      { type: 'text', text: 'Editor' }, { type: 'image', data: 'AQI=', mimeType: 'image/jpeg' }]);
  });

  it('never treats a display capture as a window click target', async () => {
    bind();
    reply(shot, { ...shot, scope: 'screen', screen: shot.window });
    const result = await run(`
      let a = await cua.getApp('Editor')
      await a.getScreenshot()
      await a.getScreenshot({scope: 'screen', displayId: 2})
      await a.click([10, 20])`);
    expect(result.structuredContent?.error).toMatch(/capture the target window/i);
    expect(execute.mock.calls.at(-1)?.[0]).toEqual({ command: 'screenshot', arguments: { scope: 'screen', displayId: 2 } });
  });

  it('requires explicit physical input for drags and right clicks and never substitutes it after rejection', async () => {
    for (const code of ["await a.click([20,20],{mouseButton:'right'})","await a.drag([1,2],[3,4])","await a.click([0,9999])"]) {
      bind();
      reply(shot);
      expect((await run("let a = await cua.getApp('Editor'); await a.getScreenshot(); "+code)).isError).toBe(true);
    }
    expect(commands()).not.toContain('click');
    expect(commands()).not.toContain('drag');
    bind();
    reply(shot, ok, ok);
    const result = await run("let a = await cua.getApp('Editor'); await a.getScreenshot(); await a.click([20,20],{mouseButton:'right',physical:true}); await a.drag([1,2],[3,4],{physical:true})");
    expect(result.isError).toBeFalsy();
    expect(execute.mock.calls.at(-2)?.[0].arguments).toMatchObject({ ...target, physical:true, mouse_button:'right' });
    expect(execute.mock.calls.at(-1)?.[0].arguments).toEqual({ ...target, from_x:-99.5,from_y:71,to_x:-98.5,to_y:72 });
    execute.mockResolvedValueOnce({ ok: false, errorCode: 'invalid_request', error: 'Unsupported' });
    expect((await run('await a.click([2,3])')).isError).toBe(true);
    expect(commands().filter(c=>c==='click')).toHaveLength(2);
  });

  it('keeps AX text when a combined screenshot fails and reports a lost post-action observation without replay', async () => {
    bind();
    reply({ ...state, screenshot: null, screenshotError: { code:'screen_capture_not_granted' } }, ok);
    const result = await run("let a = await cua.getApp('Editor'); await a.getAXStateAndScreenshot()");
    expect(result.structuredContent).toMatchObject({ text:'Editor', screenshotError:{code:'screen_capture_not_granted'} });
    execute.mockRejectedValueOnce(new Error('Timed out'));
    expect(await run('await a.click(2); await a.getAXState()')).toMatchObject({ isError:true, structuredContent:{ actionDelivered:true, error:'Timed out' } });
    expect(commands().slice(-2)).toEqual(['click','get_app_state']);
    bind();
    await run("await cua.getApp('Editor')");
    expect(execute.mock.calls.at(-1)?.[0].arguments.disableDiff).toBe(true);
  });

  it('observes uncertain delivery once and never substitutes a failed read for the original failure', async () => {
    bind();
    const uncertain = { ok: false, errorCode: 'input_delivery_uncertain', error: 'Check first' };
    execute.mockResolvedValueOnce(uncertain).mockRejectedValueOnce(new Error('Timeout'));
    const result = await run("let a = await cua.getApp('Editor'); await a.performSecondaryAction(3,'open'); await a.getAXState()");
    expect(result.structuredContent?.error).toBe('input_delivery_uncertain: Check first');
    expect(result.structuredContent).not.toHaveProperty('actionDelivered');
    expect(commands().slice(3)).toEqual(['perform_secondary_action','get_app_state']);
    execute.mockResolvedValueOnce(uncertain);
    reply({ ...state, window_id: 8, text: 'Other window' });
    const changed = await run("await a.performSecondaryAction(4,'open')");
    expect(changed.structuredContent).toMatchObject({ error: 'input_delivery_uncertain: Check first', bindingsReset: true });
    expect(JSON.stringify(changed)).not.toContain('Other window');
  });

  it('keeps menu and form controls scoped to the selected PID and window', async () => {
    bind();
    const field = { ...state, focusedElement: { role: 'AXTextField', focused: true, settable: true, index: '5', value: 'Name' } };
    reply({ app, text: 'Menu' }, ok, ok, { ...state, target: {index:'5'} }, ok, field, ok,
      { ...state, target: field.focusedElement }, { ...ok, target: { role: 'AXSlider' } }, ok);
    const result = await run(`
      let a = await cua.getApp('Editor')
      await a.getAXState({accessibilityScope:'menu_bar'})
      await a.click({role:'AXMenuBarItem',title:'File'},{accessibilityScope:'menu_bar'})
      await a.dismiss()
      await a.typeText('Name', 5)
      await a.selectOption(7, 'Choice')
      await a.setValue(8, '0.3')
      await a.scroll(4, 'down', 2)`);
    expect(result.isError).toBeFalsy();
    expect(execute.mock.calls[3][0].arguments).not.toHaveProperty('window_id');
    expect(execute.mock.calls[4][0].arguments).toMatchObject({ accessibilityScope:'menu_bar', selector:{title:'File'} });
    for (const [call] of execute.mock.calls.slice(4)) expect(call.arguments).toMatchObject(target);
    expect(commands().slice(4)).toStrictEqual([
      'click', 'dismiss', 'get_app_state', 'type_text', 'get_app_state', 'select_option', 'get_app_state', 'set_value', 'scroll',
    ]);
  });

  it('only toggles when needed, observes delayed state without repeating and refuses to clear a radio', async () => {
    bind();
    const off = { ...state, text:'5 checkbox value=off' };
    const on = { ...state, text:'5 checkbox value=on' };
    reply(off, ok, off, on, on, { ...state, text:'6 radio button value=on' });
    const result = await run("let a = await cua.getApp('Editor'); await a.setChecked(5,true); await a.setChecked(5,true); await a.setChecked(6,false)");
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error).toMatch(/radio/);
    expect(commands().filter(c=>c==='click')).toHaveLength(1);
    expect(execute.mock.calls[3][0].arguments).toMatchObject({ ...target, rootElementIndex: 5, maxDepth: 0 });
  });

  it('stops on a stale target, a timed-out observation, or a rejected dispatch', async () => {
    for (const invalid of [{ ...state, window_id: 8 }, { ...state, app: { pid: 43 } }, { ...state, settling:{timedOut:true} }]) {
      reply({ apps:[app] }, { app, windows:[window] }, { ...invalid, text: 'Unconfirmed window' });
      const failed = await run("let a = await cua.getApp('Editor'); await a.click(2)");
      expect(failed.isError).toBe(true);
      expect(JSON.stringify(failed)).not.toContain('Unconfirmed window');
    }
    expect(commands()).not.toContain('click');
    for (const failure of [null, { success:false, error:'missing' }, { ok:false }]) {
      bind();
      reply(failure);
      expect((await run("let a = await cua.getApp('Editor'); await a.click(2); await a.pressKey('Return')")).isError).toBe(true);
    }
    expect(commands()).not.toContain('press_key');
  });
});
