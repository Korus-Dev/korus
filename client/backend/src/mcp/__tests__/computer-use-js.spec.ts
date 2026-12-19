import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialSnapshot } from '@workspace/core/snapshot';
import { turnStarted, turnCompleted } from '../../__tests__/support/conversation-activity';
import { AppMcpService } from '../service';
import { appDeveloperInstructions } from '../agent-prompts';
import type { ComputerUseClient } from '../computer-use-tools';

describe('Computer Use scripts', () => {
  const agent = 'agent-dina';
  const app = { pid: 42, localizedName: 'Editor' };
  const window = { window_id: 5, is_key: true, is_minimized: false, has_sheet: false };
  const next = { ...window, window_id: 6 };
  const execute = vi.fn<ComputerUseClient['execute']>();
  const commands = () => execute.mock.calls.map(([input]) => input.command);
  const reply = (...results: unknown[]) => {
    for (const result of results) execute.mockResolvedValueOnce({ ok: true, result });
  };
  let service: AppMcpService;
  let enabled: boolean;
  const run = (code: string) => service.callTool(agent, 'cujs', { code, title: 'Editing' });

  beforeEach(async () => {
    enabled = true;
    execute.mockReset();
    service = new AppMcpService({ snapshot: createInitialSnapshot(), computerUseEnabled: () => enabled, computerUse: {
      execute, stop: vi.fn().mockResolvedValue({ stopped: true }),
    } });
    await service.start();
    service.handleBackendEvent(turnStarted(agent, 'first'));
    reply({ apps: [app] }, { app, windows: [window] }, { success: true, app, window, window_id: 5, text: 'Editor' });
  });

  afterEach(async () => {
    await service.stop();
  });

  it('exposes one script surface with matching skill and only when Computer Use is available', async () => {
    const read = await service.callTool(agent, 'read-skill', { name: 'korus-computer-use' });
    const markdown = String(read.structuredContent?.markdown);
    const prompt = (available: boolean) => appDeveloperInstructions(createInitialSnapshot().agents[0]!,
      { computerUseEnabled: true, chromeEnabled: false }, { skills: available ? [{ name: 'korus-computer-use', description: '', markdown }] : [] });
    expect(markdown).toContain('cua.getApp');
    expect(markdown).not.toMatch(/\bpid\b/i);
    expect(prompt(true)).toContain('cujs');
    expect(prompt(true)).toContain('- korus-computer-use:');
    expect(prompt(true) + markdown).not.toMatch(/load korus-computer-use|read `structuredContent`|tools.mcp__\w+__cujs/);
    expect(prompt(false)).not.toContain('cujs');
    expect(prompt(true) + markdown).not.toMatch(/computer_use_(start|click|press_key)/);
    expect((await service.callTool(agent, 'computer-use-list-apps', {})).isError).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });

  it('keeps discovery and screenshot coordinates local to the bound app and never moves the real pointer', async () => {
    execute.mockReset();
    reply({ apps: [app] }, { apps: [app] }, { apps: [app] }, { app, windows: [window] }, { app, window_id: 5, text: 'Editor' },
      { app, window_id: 5, text: 'Picture', screenshot: { window: { bounds: { x: -100, y: 7, width: 100, height: 80 } },
        image: { dataBase64: 'AQI=', scaleFactor: 2 } } }, { success: true });
    const result = await run(`
      const apps = await cua.listApps({emit:false})
      const {apps: all} = await cua.getState()
      if (all[0].id !== apps[0].id || all[0].id !== 'Editor') throw Error('unusable identity')
      const a = await cua.getApp(apps[0].id)
      const {state, screenshot} = await a.getAXStateAndScreenshot()
      if (state === 'Picture' && screenshot[1] === 2) await a.click([24, 32])`);
    expect(result.isError).toBeFalsy();
    expect(execute.mock.calls.at(-1)?.[0]).toEqual({ command: 'click',
      arguments: { pid: 42, window_id: 5, x: -88, y: 23, window_targeted: true } });
    expect((await run("await a.click([4,2], {mouseButton:'right'})")).isError).toBe(true);
    expect(commands().filter(c => c === 'click')).toHaveLength(1);
  });

  it('ends the failed block on uncertain delivery but keeps the same window for inspection', async () => {
    execute.mockResolvedValueOnce({ ok: false, errorCode: 'input_delivery_uncertain', error: 'Unknown' });
    reply({ app, window_id: 5, text: 'Changed' });
    await run("let a = await cua.getApp('Editor')");
    const result = await run("try { await a.performSecondaryAction(1,'open') } catch {} await a.click(2)");
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ text: 'Changed', error: expect.stringContaining('input_delivery_uncertain') });
    expect(result.content).toContainEqual({ type: 'text', text: 'Changed' });
    expect(result.content).toContainEqual({ type: 'text', text: expect.stringContaining('input_delivery_uncertain') });
    expect(result.structuredContent).not.toHaveProperty('actionDelivered');
    expect(commands().slice(3)).toEqual(['perform_secondary_action', 'get_app_state']);
    reply({ app, window_id: 5, text: 'Ready' });
    expect((await run('await a.getAXState()')).content).toEqual([{ type: 'text', text: 'Ready' }]);
    expect(result.structuredContent?.bindingsReset).toBe(false);
    expect(commands().slice(3)).toEqual(['perform_secondary_action', 'get_app_state', 'get_app_state']);
    expect(execute.mock.calls.at(-1)?.[0].arguments).toMatchObject({ pid: 42, window_id: 5, disableDiff: true });
  });

  it('interrupts an in-flight block when the turn ends', async () => {
    execute.mockImplementationOnce(async () => {
      service.handleBackendEvent(turnCompleted(agent, 'first', { status: 'interrupted' }));
      return { ok: true, result: { success: true } };
    });
    expect((await run("let a = await cua.getApp('Editor'); await a.click(1); await a.click(2)")).isError).toBe(true);
    expect(commands().slice(3)).toEqual(['click']);
  });

  it('checks availability between actions and rejects parallel or detached calls before dispatch', async () => {
    expect((await run("cua.getApp('Editor')")).isError).toBe(true);
    expect((await run("await Promise.all([cua.getApp('Editor'),cua.listApps()])")).isError).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    execute.mockImplementationOnce(async () => {
      enabled = false;
      return { ok: true, result: { success: true } };
    });
    expect((await run("let a = await cua.getApp('Editor'); await a.click(1); await a.click(2)")).isError).toBe(true);
    expect(commands().slice(3)).toEqual(['click']);
  });

  it('binds a running app by its exact path only after checking the process path', async () => {
    execute.mockReset();
    const path = '/Applications/Editor.app';
    const bundleIdentifier = 'example.editor';
    const running = { ...app, bundleIdentifier };
    for (const actual of [path, '/Other/Editor.app']) {
      reply({ apps: [running] }, { apps: [{ path, bundleIdentifier }] },
        { app: { ...running, path: actual }, windows: [window] });
      if (actual === path) reply({ app, window_id: 5, text: 'Editor' });
      const result = await run("await cua.getApp('/Applications/Editor.app')");
      expect(Boolean(result.isError)).toBe(actual !== path);
    }
    expect(commands().filter(c => c === 'get_app_state')).toHaveLength(1);
    expect(commands()).not.toContain('launch_app');
  });

  it('never reports an uncertain dispatch as delivered, even after earlier success', async () => {
    reply({ success: true });
    execute.mockResolvedValueOnce({ ok: false, errorCode: 'input_delivery_uncertain', error: 'Uncertain' });
    reply({ app, window_id: 5, text: 'Updated' });
    const result = await run("let a = await cua.getApp('Editor'); await a.click(2); await a.click(3); await a.click(4)");
    expect(result.isError).toBe(true);
    expect(result.structuredContent).not.toHaveProperty('actionDelivered');
    expect(commands().slice(3)).toEqual(['click', 'click', 'get_app_state']);
  });

  it('follows a unique new window and uses structured focus even when the AX diff contains compound flags', async () => {
    expect((await run("let app = await cua.getApp('Editor')")).isError).toBeFalsy();
    const field = { role: 'AXTextField', index: '862', focused: true, settable: true, value: '' };
    const state = { success: true, app, window: next, window_id: 6, focusedElement: field,
      text: '+   862 text field [focused,settable] value="" actions=confirm' };
    const desktop = { ...window, is_desktop: true, is_key: false };
    reply({ app, windows: [desktop] }, { key: 'cmd+n', success: true }, { app, windows: [desktop] },
      { app, windows: [{ ...desktop, window_id: 3 }, next] },
      { success: true }, state, { success: true }, { ...state, focusedElement: { ...field, value: 'example' } },
      { success: true }, { ...state, text: 'Result' });
    const result = await run(`
      await app.pressKey('super+n')
      await app.pressKey('super+shift+g')
      await app.paste('example')
      await app.pressKey('Return')
      await app.getAXState()`);
    expect(result.content).toEqual([{ type: 'text', text: 'Result' }]);
    expect(commands().slice(3)).toEqual(['list_windows', 'press_key', 'list_windows', 'list_windows', 'press_key',
      'get_app_state', 'paste', 'get_app_state', 'press_key', 'get_app_state']);
    for (const [input] of execute.mock.calls.slice(7)) expect(input.arguments).toMatchObject({ pid: 42, window_id: 6 });
    expect(execute.mock.calls[8][0].arguments.includeDebug).toBe(true);
    expect(execute.mock.calls.at(-1)?.[0].arguments.disableDiff).toBe(true);
    service.handleBackendEvent(turnCompleted(agent, 'first'));
    service.handleBackendEvent(turnStarted(agent, 'second'));
    expect((await run('await app.click(1)')).isError).toBe(true);
    expect(commands()).toHaveLength(13);
  });

  it('reports a delivered shortcut separately when rebinding is ambiguous and never sends the next key', async () => {
    reply({ app, windows: [window] }, { success: true }, { app, windows: [window, next, { ...next, window_id: 7 }] });
    const result = await run("let a = await cua.getApp('Editor'); await a.pressKey('super+n'); await a.pressKey('Return')");
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ actionDelivered: true });
    expect(commands().slice(3)).toEqual(['list_windows', 'press_key', 'list_windows']);
  });

  it('can inspect, select, paste, verify and click in one block even when the helper normally returns diffs', async () => {
    const state = { app, window_id: 5, text: '12 text field value="Old"' };
    const focusedElement = { role: 'AXTextField', index: '12', focused: true, settable: true, value: 'Old' };
    const ok = { success: true };
    reply(state, ok, { ...state, focusedElement }, ok, { ...state, focusedElement: { ...focusedElement, value: 'New' } }, ok, { ...state, text: 'Sent' });
    const result = await run(`
      let app = await cua.getApp('Editor')
      if ((await app.getAXState({emit:false})).includes('Old')) {
        await app.selectText(12, 'Old')
        await app.paste('New')
        await app.click(7)
        await app.getAXState()
      }`);
    expect(result.content.at(-1)).toEqual({ type: 'text', text: 'Sent' });
    expect(commands().slice(3)).toEqual(['get_app_state', 'select_text', 'get_app_state', 'paste', 'get_app_state', 'click', 'get_app_state']);
    expect(execute.mock.calls[3][0].arguments.disableDiff).toBe(true);
    expect(execute.mock.calls.at(-1)?.[0].arguments.disableDiff).toBe(true);
  });

  it.each(["pressKey('Return')", 'click(7)'])('keeps the edit guard and binding after blocking %s', async submit => {
    const focusedElement = { role: 'AXTextField', index: '12', focused: true, settable: true, value: '' };
    const state = { app, window, window_id: 5, text: 'Input', focusedElement };
    const changed = { ...state, focusedElement: { ...focusedElement, value: 'changed' } };
    reply(state, { success: true }, changed, changed, changed);
    const result = await run(`let a = await cua.getApp('Editor'); await a.paste('expected'); await a.${submit}; await a.click(2)`);
    expect(result.isError).toBe(true);
    expect(commands().slice(3)).toEqual(['get_app_state', 'paste', 'get_app_state']);
    expect((await run('await a.getAXState()')).content.at(-1)).toEqual({ type: 'text', text: 'Input' });
    expect(result.structuredContent?.bindingsReset).toBe(false);
    expect((await run(`await a.${submit}`)).isError).toBe(true);
    expect(commands().slice(6)).toEqual(['get_app_state', 'get_app_state']);
  });

  it('bounds guest code and allows only the app interface, including in loops', async () => {
    expect((await run('process.exit()')).isError).toBe(true);
    expect((await run('while (true) {}')).isError).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    reply({ success: true }, { success: true }, { app, window, window_id: 5, text: 'Updated' });
    const result = await run("let a = await cua.getApp('Editor'); for (const i of [5,6]) await a.click(i); await a.getAXState()");
    expect(result.content.at(-1)).toEqual({ type: 'text', text: 'Updated' });
    expect(commands().slice(3)).toEqual(['click', 'click', 'get_app_state']);
  });
});
