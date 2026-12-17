import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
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
    const live = { ...input, engine: 'gemini', geminiLiveTranscription: true, pilotMode: 'gemini', encryptedGeminiApiKey: 'Z2VtaW5p' };
    expect(await rpc(backendMethods.speechSettingsSave, { input: live })).toMatchObject({ result: null });
    const restored = new AppStateStore(home);
    const reloaded = await restored.load();
    expect(reloaded.general.missionInstructions).toBe('Keep this preference');
    expect(JSON.stringify(reloaded)).not.toContain(input.encryptedApiKey);
    expect(JSON.stringify(reloaded)).not.toContain(live.encryptedGeminiApiKey);
    const restarted = new AppBackendServer({ version: 'test', snapshot: reloaded, speechSettings: restored });
    expect(await restarted.handleMessage(createAppRpcRequest(2, backendMethods.speechSettingsGet))).toMatchObject({ result: live });
  } finally { await rm(home, { recursive: true, force: true }); }
});

it('commits speech independently of a dirty roster and never replays a failed opt-in', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'speech-settings-'));
  const settings = path.join(home, 'settings.json');
  const roster = path.join(home, 'roster.json');
  try {
    const store = new AppStateStore(home);
    const snapshot = await store.load();
    const apple = { engine: 'apple', pilotMode: 'apple', pilotEnabled: true, openaiLiveTranscription: false };
    const realtime = { ...apple, pilotMode: 'realtime' };
    await store.saveSpeechSettings(snapshot, apple);
    snapshot.teams.push({ id: 'dirty', name: 'Dirty', agentIds: [] });
    await rename(roster, roster + '.saved');
    await mkdir(roster);
    await store.saveSpeechSettings(snapshot, realtime);
    expect(store.getSpeechSettings()).toStrictEqual(realtime);
    expect(JSON.parse(await readFile(settings, 'utf8')).data.speech).toStrictEqual(realtime);
    await rm(roster, { recursive: true });
    await rename(roster + '.saved', roster);
    await Promise.all([store.saveSpeechSettings(snapshot, apple), store.save(snapshot)]);
    await rename(settings, settings + '.saved');
    await mkdir(settings);
    await expect(store.saveSpeechSettings(snapshot, realtime)).rejects.toThrow();
    expect(store.getSpeechSettings()).toStrictEqual(apple);
    await rm(settings, { recursive: true });
    await rename(settings + '.saved', settings);
    snapshot.general.missionInstructions = 'Keep';
    await store.save(snapshot);
    const restarted = new AppStateStore(home);
    expect((await restarted.load()).general.missionInstructions).toBe('Keep');
    expect(restarted.getSpeechSettings()).toStrictEqual(apple);
  } finally { await rm(home, { recursive: true, force: true }); }
});
