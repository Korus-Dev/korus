import { expect, it, vi } from 'vitest';
import { backendMethods } from '@workspace/core/backend-protocol/methods';
import { defaultHarnessProvider } from '@workspace/core/provider-capabilities';
import { AppBackendServer } from '../server';
import { ProviderDriverRpc } from '../driver-rpc';
import { scriptedDriver } from './support/scripted-driver';
import { createTestSnapshot } from './server-test-fixtures';

it('keeps Pilot out of chat, rejects unrecognized calls and interrupts pending interpretation', async () => {
  const snapshot = createTestSnapshot();
  const { driver, script, respondOnce, sentPrompts } = scriptedDriver(defaultHarnessProvider);
  const alternate = snapshot.providerConnections!.find(item => item.provider !== defaultHarnessProvider)!.provider;
  const other = scriptedDriver(alternate);
  const server = new AppBackendServer({ version: 'test', snapshot, driverRpc: new ProviderDriverRpc(new Map([[defaultHarnessProvider, driver], [alternate, other.driver]])) });
  const request = (id: string, cancel = false) => server.handleMessage({ jsonrpc: '2.0', id,
    method: cancel ? backendMethods.pilotCancel : backendMethods.pilotInterpret,
    params: { generationId: 'test', prompt: 'Open settings', cwd: '/private' } });
  const call = { tool: 'settings', color: '', workspace: '', agent: '', repository: '', mission: '', text: '', engine: '', model: '' };
  try {
    respondOnce('generateText', () => ({ text: JSON.stringify({ calls: [call] }) }));
    expect(await request('1')).toMatchObject({ result: [call] });
    expect(script.calls('generateText')[0]?.args[1]).toMatchObject({ complexity: 'normal', cwd: expect.not.stringMatching(/^\/private$/), outputSchema: expect.any(Object) });
    respondOnce('generateText', () => ({ text: JSON.stringify({ calls: [call, { ...call, tool: 'delete' }] }) }));
    await expect(request('2')).rejects.toThrow();
    let signal: AbortSignal | undefined;
    script.on('generateText', (_context: unknown, input: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      signal = input.signal;
      signal.addEventListener('abort', () => reject(signal?.reason), { once: true });
    }));
    const pending = request('3');
    await vi.waitFor(() => expect(signal).toBeDefined());
    await request('4', true);
    await expect(pending).rejects.toThrow();
    expect(signal?.aborted).toBe(true);
    expect(snapshot.agents).toEqual([]);
    expect(sentPrompts()).toEqual([]);
    await server.handleMessage({ jsonrpc: '2.0', id: 'pref', method: backendMethods.clientPreferencesUpdate,
      params: { input: { general: { preferredProviders: { local: alternate } } } } });
    script.on('generateText', () => ({ text: JSON.stringify({ calls: [call] }) }));
    other.respondOnce('generateText', () => ({ text: JSON.stringify({ calls: [call] }) }));
    expect(await request('preferred')).toMatchObject({ result: [call] });
    expect(other.script.calls('generateText')).toHaveLength(1);
    snapshot.providerConnections = [];
    await expect(request('5')).rejects.toThrow();
  } finally { await server.close(); }
});
