import { mkdir, mkdtemp, readFile, rm, writeFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as multi from '@korus-dev/multi-agent-sdk';
import { createScriptedHarness } from '@korus-dev/multi-agent-sdk/testing';
import { AppBackendServer } from '../../server';
import { createTestSnapshot } from '../../__tests__/server-test-fixtures';
import { ProviderSetup } from '../../provider-setup';
import { createEmptySnapshot } from '@workspace/core/snapshot';
import { ProviderDriverRpc, createProviderDriver } from '../../driver-rpc';
import { ProviderUpdateRuntime } from '../../provider-update-runtime';
import { createProviderLifecycles } from '../../provider-lifecycle';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'cursor-connection-'));
  vi.stubEnv('HOME', root);
  vi.stubEnv('APP_HOME', path.join(root, 'app'));
  vi.stubEnv('KORUS_HOME', undefined);
  vi.stubEnv('PATH', root);
  vi.stubEnv('SHELL', path.join(root, 'no-shell'));
  vi.stubEnv('CURSOR_API_KEY', 'synthetic-api-key');
  vi.stubEnv('CURSOR_AUTH_TOKEN', 'synthetic-auth-token');
  vi.stubEnv('CURSOR_CONFIG_DIR', '/wrong-cursor-home');
  await writeFile(path.join(root, 'cliVersion'), '2026.10.22-27dcf5f');
  await writeFile(path.join(root, 'agent'), `#!${process.execPath}
const fs=require('node:fs');
const root=${JSON.stringify(root)};
const args=process.argv.slice(2);
if(args[0]==='--no-auto-update')args.shift();
fs.appendFileSync(root+'/calls',JSON.stringify({args,browser:process.env.NO_OPEN_BROWSER,home:process.env.CURSOR_CONFIG_DIR,store:process.env.AGENT_CLI_CREDENTIAL_STORE,apiKey:Boolean(process.env.CURSOR_API_KEY),authToken:Boolean(process.env.CURSOR_AUTH_TOKEN)})+'\\n');
if(args[0]==='about')console.log(JSON.stringify({cliVersion:fs.readFileSync(root+'/cliVersion','utf8'),latestStatus:'up_to_date'}));
else if(args[0]==='update')console.log('updated');
else process.exit(98);
`, { mode: 0o700 });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });
async function calls() { return (await readFile(path.join(root, 'calls'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); }
describe('Cursor CLI connection boundary', () => {
  it('counts an in-flight native login as busy so upgrades cannot stop it', async () => {
    const { harness, script } = createScriptedHarness('cursor');
    vi.spyOn(multi, 'createHarness').mockReturnValue(harness);
    const driver = createProviderDriver('cursor');
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    script.on('authenticate', async () => {
      await pending;
      return { kind: 'cursor', connected: true, state: { loggedIn: true } };
    });
    const rpc = new ProviderDriverRpc(new Map([['cursor', driver]]));
    const login = rpc.handle('driver/provider/authentication', { provider: 'cursor', action: 'login' });
    try {
      await vi.waitFor(() => expect(script.calls('authenticate')).toHaveLength(1));
      expect(rpc.isBusy('cursor')).toBe(true);
      finish();
      await login;
      expect(rpc.isBusy('cursor')).toBe(false);
    } finally { finish(); await rpc.close(); }
  });

  it('keeps native update inspection and execution free of ambient API credentials after PATH discovery', async () => {
    const runtime = new ProviderUpdateRuntime({ command: provider => provider, claudeHome: () => '/unused' });
    const installation = await runtime.inspect('cursor');
    await runtime.upgrade(installation);
    expect(await calls()).toMatchObject([
      { args: ['about', '--format', 'json'], apiKey: false, authToken: false, browser: '1' },
      { args: ['update'], apiKey: false, authToken: false, browser: '1' },
    ]);
  });

  it('inspects the selected private home and refuses an updater that would install a second CLI there', async () => {
    const lifecycle = createProviderLifecycles().get('cursor')!;
    let selected = { homePath: path.join(root, 'saved-private', '.cursor'), isolated: true, shareSkills: false };
    const runtime = new ProviderUpdateRuntime({ command: provider => provider, claudeHome: () => '/unused', cursorHome: () => selected });
    const installation = await runtime.inspect('cursor');
    expect(installation.command).toBeUndefined();
    await expect(runtime.upgrade(installation)).rejects.toThrow('Manual');
    expect((await calls()).map(call => ({ args: call.args, home: call.home, store: call.store }))).toStrictEqual([
      { args: ['about', '--format', 'json'], home: selected.homePath, store: 'file' },
    ]);
    selected = lifecycle.home(createEmptySnapshot());
    const existing = await runtime.inspect('cursor');
    expect(existing.identity).not.toBe(installation.identity);
    expect(existing.command).toBeDefined();
    // A stale existing-home installation cannot bypass the separate-home updater gate.
    selected = { homePath: path.join(root, 'saved-private', '.cursor'), isolated: true, shareSkills: false };
    await expect(runtime.upgrade(existing)).rejects.toThrow('Manual');
    expect((await calls()).some(call => call.args[0] === 'update')).toBe(false);
  });

  it('detects agent, cursor-agent and grok without offering a separate home', async () => {
    const lifecycle = createProviderLifecycles().get('cursor')!;
    const snapshot = createEmptySnapshot();
    expect(lifecycle.installed(snapshot)).toBe(true);
    await rename(path.join(root, 'agent'), path.join(root, 'cursor-agent'));
    expect(lifecycle.installed(snapshot)).toBe(true);
    await rename(path.join(root, 'cursor-agent'), path.join(root, 'grok'));
    expect(lifecycle.installed(snapshot)).toBe(true);
    await writeFile(path.join(root, 'cliVersion'), '2.0.21');
    const updater = new ProviderUpdateRuntime({ command: provider => provider, claudeHome: () => '/unused' });
    expect(await updater.inspect('cursor')).toMatchObject({ provider: 'cursor', executable: path.join(root, 'grok'), version: '2.0.21', status: 'current' });
    const home = lifecycle.home(snapshot);
    expect(home).toStrictEqual({ homePath: path.join(root, '.cursor'), isolated: false, shareSkills: false });
    await expect(lifecycle.prepareHome(home, false)).resolves.toBeUndefined();
    expect(() => lifecycle.home(snapshot, { isolated: true, shareSkills: false })).toThrow('separate');
    expect(lifecycle.install).toBeUndefined();
  });

  it('preserves a saved private account without silently switching to the existing login', async () => {
    const snapshot = createEmptySnapshot();
    const lifecycle = createProviderLifecycles().get('cursor')!;
    const home = { homePath: path.join(root, 'saved-private', '.cursor'), isolated: true, shareSkills: false };
    await mkdir(home.homePath, { recursive: true });
    await lifecycle.prepareHome(home, false);
    snapshot.general.providerHomes = { cursor: home };
    const factory = vi.spyOn(multi, 'createHarness').mockReturnValue(createScriptedHarness('cursor').harness);
    const driver = createProviderDriver('cursor', { generalSettings: snapshot.general });
    try {
      snapshot.general.providerHomes.cursor = { homePath: '/wrong-home', isolated: false, shareSkills: false };
      expect(factory).toHaveBeenCalledExactlyOnceWith('cursor', expect.objectContaining({ home: home.homePath }));
    } finally { await driver.close(); }
  });

  it('reads the live steering preference and falls back to construction settings without a getter', async () => {
    const factory = vi.spyOn(multi, 'createHarness').mockImplementation((_, options) => {
      const { harness, script } = createScriptedHarness('cursor');
      script.on('getCapabilities', () => ({ steerPrompt: options?.cursor?.steeringFallback?.() }));
      return harness;
    });
    const snapshot = createTestSnapshot();
    snapshot.agents = [{ id: 'steer', name: 'A', provider: 'cursor', folder: '/repo', status: { type: 'idle' }, createdAt: '', updatedAt: '' }];
    const live = createProviderDriver('cursor', { getGeneralSettings: () => snapshot.general });
    const fixed = createProviderDriver('cursor', { generalSettings: { ...snapshot.general, cursorSteeringFallbackEnabled: true } });
    const server = new AppBackendServer({ version: 'test', snapshot, driverRpc: new ProviderDriverRpc(new Map([['cursor', live]])) });
    try {
      expect(factory.mock.calls[1]![1]?.cursor?.steeringFallback?.()).toBe(true);
      for (const enabled of [true, false]) {
        const result = await server.handleMessage({ jsonrpc: '2.0', id: 'setting', method: 'settings/update', params: { input: { general: { cursorSteeringFallbackEnabled: enabled } } } });
        expect(result).toMatchObject({ result: { providerRuntimes: expect.arrayContaining([expect.objectContaining({ provider: 'cursor', capabilities: expect.objectContaining({ steerPrompt: enabled }) })]) } });
      }
    } finally { await server.close(); await fixed.close(); }
  });

  it('rejects new isolated setup at admission and preserves saved settings and credential files', async () => {
    const snapshot = createEmptySnapshot();
    const home = { homePath: path.join(root, 'saved-private', '.cursor'), isolated: true, shareSkills: false };
    await mkdir(home.homePath, { recursive: true });
    const credential = path.join(home.homePath, 'auth.json');
    await writeFile(credential, 'synthetic-retained-credential');
    snapshot.general.providerHomes = { cursor: home };
    const persist = vi.fn(async () => {}), reconnect = vi.fn(async () => {});
    const setup = new ProviderSetup(snapshot, persist, reconnect, new Map([['cursor', createProviderLifecycles().get('cursor')!]]));
    await setup.initialize();
    persist.mockClear();
    await expect(setup.configure('cursor', { isolated: true, shareSkills: false })).rejects.toThrow('separate');
    expect(snapshot.general.providerHomes.cursor).toStrictEqual(home);
    expect(await readFile(credential, 'utf8')).toBe('synthetic-retained-credential');
    expect(persist).not.toHaveBeenCalled();
    expect(reconnect).not.toHaveBeenCalled();
  });
});
