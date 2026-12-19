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
  let run: (code: string, launchIfNeeded?: boolean) => Promise<CallToolResult>;

  beforeEach(() => {
    turn = new AbortController();
    execute.mockReset();
    const plugin = createComputerUseToolModuleProvider({ execute, stop: vi.fn().mockResolvedValue({ stopped: true }) }).createTurn(turn.signal);
    plugin.register({ registerTool(name: string, _: unknown, handler: (args: object) => Promise<CallToolResult>) {
      if (name === 'cujs') run = (code, launchIfNeeded) => handler({ code, launchIfNeeded, title: 'Testing' });
    } } as unknown as McpServer);
  });
  afterEach(() => turn.abort());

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
      reply({ apps: [app] }, { app, windows: [{ ...window, ...change }] }, state);
      expect((await run(`let a = await cua.getApp('Editor'); await a.pressKey('${key}')`)).isError).toBe(true);
    }
    expect(commands()).not.toContain('press_key');
    bind();
    reply(ok, { ...state, text: 'Address field' });
    expect((await run("let a = await cua.getApp('Editor'); await a.pressKey('super+t'); await a.getAXState()")).content.at(-1))
      .toEqual({ type: 'text', text: 'Address field' });
    expect(execute.mock.calls.at(-2)?.[0].arguments).toEqual({ ...target, key: 'super+t', require_key_window: true });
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
    reply({ app, text: 'Menu' }, ok, ok, ok, field, ok, ok, ok);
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
    expect(commands().slice(4)).toEqual(['click','dismiss','type_text','get_app_state','select_option','set_value','scroll']);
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
