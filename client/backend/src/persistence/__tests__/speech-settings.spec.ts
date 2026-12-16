import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { backendMethods } from '@workspace/core/backend-protocol/methods';
import { createAppRpcRequest } from '@workspace/core/backend-protocol/rpc';
import { AppBackendServer } from '../../server';
import { AppStateStore } from '../store';

it('keeps desktop speech settings in settings.json across unrelated saves, outside snapshots and other clients', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'speech-settings-'));
  try {
    const store = new AppStateStore(home);
    const snapshot = await store.load();
    const server = new AppBackendServer({ version: 'test', snapshot, speechSettings: store });
    const rpc = (method: string, params?: unknown) => server.handleMessage(createAppRpcRequest(1, method, params));
    const input = { engine: 'openai', pilotEnabled: false, pilotMode: 'apple', pilotIntroSeen: true,
      openaiLiveTranscription: true, encryptedApiKey: 'Y2lwaGVydGV4dA==' };
    expect(await rpc(backendMethods.speechSettingsGet)).toMatchObject({ result: null });
    expect(await rpc(backendMethods.speechSettingsSave, { input })).toMatchObject({ result: null });
    expect(await rpc(backendMethods.speechSettingsGet, { _clientId: 'phone' })).toHaveProperty('error');
    expect(await rpc(backendMethods.speechSettingsSave, { _clientId: 'phone', input: { ...input, pilotEnabled: true } })).toHaveProperty('error');
    expect(await rpc(backendMethods.speechSettingsSave, { input: { ...input, apiKey: 'plaintext' } })).toHaveProperty('error');
    snapshot.general.missionInstructions = 'Keep this preference';
    await store.save(snapshot);
    const saved = JSON.parse(await readFile(path.join(home, 'settings.json'), 'utf8'));
    expect(saved.data.speech).toStrictEqual(input);
    const restored = new AppStateStore(home);
    const reloaded = await restored.load();
    expect(reloaded.general.missionInstructions).toBe('Keep this preference');
    expect(JSON.stringify(reloaded)).not.toContain(input.encryptedApiKey);
    const restarted = new AppBackendServer({ version: 'test', snapshot: reloaded, speechSettings: restored });
    expect(await restarted.handleMessage(createAppRpcRequest(2, backendMethods.speechSettingsGet))).toMatchObject({ result: input });
  } finally { await rm(home, { recursive: true, force: true }); }
});
