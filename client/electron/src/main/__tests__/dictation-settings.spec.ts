import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SpeechSettings } from '@workspace/core/dictation';
import { DictationSettingsStore } from '../dictation-settings';

const directories: string[] = [];
afterEach(() => directories.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true })));
function setup(platform = 'darwin', secure = true) {
  const directory = mkdtempSync(path.join(tmpdir(), 'dictation-'));
  directories.push(directory);
  const crypto = {
    isEncryptionAvailable: () => secure,
    getSelectedStorageProvider: () => 'gnome_libsecret',
    encryptString: vi.fn((value: string) => Buffer.from(value.split('').reverse().join(''))),
    decryptString: vi.fn((value: Buffer) => value.toString().split('').reverse().join('')),
  };
  let saved: SpeechSettings | null = null;
  const save = vi.fn(async (value: SpeechSettings) => { saved = value; });
  const open = () => DictationSettingsStore.open(directory, crypto, platform, { load: async () => saved, save });
  return { directory, crypto, open, save };
}
describe('desktop dictation settings', () => {
  it('defaults per platform and persists engine and encrypted credentials without returning the key', async () => {
    const { open, directory, crypto, save } = setup();
    const store = await open();
    expect(store.get()).toStrictEqual({ engine: 'apple', pilotMode: 'apple', pilotEnabled: true, openaiLiveTranscription: false, appleAvailable: true, hasApiKey: false, secureStorageAvailable: true });
    expect(await store.update({ engine: 'openai', apiKey: 'test-secret' })).toStrictEqual({ engine: 'openai', pilotMode: 'apple', pilotEnabled: true, openaiLiveTranscription: false, appleAvailable: true, hasApiKey: true, secureStorageAvailable: true });
    expect(readdirSync(directory)).toStrictEqual([]);
    expect(JSON.stringify(save.mock.calls)).not.toContain('test-secret');
    const keychain = vi.spyOn(crypto, 'isEncryptionAvailable');
    expect(store.preferences().pilotMode).toBe('apple');
    expect(keychain).not.toHaveBeenCalled();
    await store.update({ pilotIntroSeen: true });
    await store.update({ pilotMode: 'realtime' });
    await store.update({ pilotEnabled: false });
    await store.update({ openaiLiveTranscription: true });
    const restored = await open();
    expect(restored.get().pilotIntroSeen).toBe(true);
    expect(restored.get().engine).toBe('openai');
    expect(restored.get().openaiLiveTranscription).toBe(true);
    expect(restored.get().pilotMode).toBe('realtime');
    expect(restored.get().pilotEnabled).toBe(false);
    expect(restored.apiKey()).toBe('test-secret');
    await restored.update({ apiKey: null });
    expect(restored.get().hasApiKey).toBe(false);
    expect(restored.get().pilotEnabled).toBe(false);
    expect((await restored.update({ pilotEnabled: true })).pilotEnabled).toBe(true);
    expect(restored.get().pilotMode).toBe('realtime');
    expect((await restored.update({ pilotMode: 'openai' })).pilotMode).toBe('openai');
    expect(restored.apiKey()).toBeUndefined();
    expect(restored.get().openaiLiveTranscription).toBe(true);
    await restored.update({ engine: 'apple' });
    expect(restored.get().openaiLiveTranscription).toBe(true);
  });
  it('keeps the legacy Realtime opt-in and separates the Pilot mode from Dictation', async () => {
    const { open, directory, save } = setup();
    writeFileSync(path.join(directory, 'dictation.json'), JSON.stringify({ engine: 'openai', pilotRealtime: true }));
    writeFileSync(path.join(directory, 'dictation-openai-key.bin'), Buffer.from('terces'));
    const store = await open();
    expect(store.apiKey()).toBe('secret');
    expect(store.get().pilotMode).toBe('realtime');
    expect(save).toHaveBeenCalledOnce();
    expect(readdirSync(directory)).toStrictEqual([]);
    expect(await store.update({ pilotMode: 'apple' })).toMatchObject({ engine: 'openai', pilotMode: 'apple' });
    await expect(store.update({ pilotMode: 'other' } as never)).rejects.toThrow('Invalid');
  });
  it('serializes windows, retries failed saves and never reimports a cleared key', async () => {
    const { open, directory, save } = setup();
    writeFileSync(path.join(directory, 'dictation-openai-key.bin'), Buffer.from('terces'));
    save.mockRejectedValueOnce(new Error('offline'));
    await expect(open()).rejects.toThrow('offline');
    const store = await open();
    expect(store.apiKey()).toBe('secret');
    await Promise.all([store.update({ apiKey: null }), store.update({ pilotEnabled: false })]);
    save.mockRejectedValueOnce(new Error('offline'));
    await expect(store.update({ pilotEnabled: true })).rejects.toThrow('offline');
    expect(store.get().pilotEnabled).toBe(false);
    expect((await open()).get()).toMatchObject({ pilotEnabled: false, hasApiKey: false });
  });
  it('rejects insecure storage and invalid input without persisting secrets', async () => {
    const { open, crypto } = setup('linux', false);
    const store = await open();
    expect(store.get()).toStrictEqual({ engine: 'openai', pilotMode: 'openai', pilotEnabled: true, openaiLiveTranscription: false, appleAvailable: false, hasApiKey: false, secureStorageAvailable: false });
    await expect(store.update({ apiKey: 'test-secret' })).rejects.toThrow('Secure storage');
    await expect(store.update({ pilotMode: 'apple' })).rejects.toThrow('unavailable');
    await expect(store.update({ engine: 'apple' })).rejects.toThrow('unavailable');
    await expect(store.update({ apiKey: 123 } as never)).rejects.toThrow('Invalid');
    await expect(store.update({ openaiLiveTranscription: 'yes' } as never)).rejects.toThrow('Invalid');
    await expect(store.update({ pilotEnabled: 'yes' } as never)).rejects.toThrow('Invalid');
    expect(crypto.encryptString).not.toHaveBeenCalled();
  });
  it('persists Google dictation independently of the selected Pilot mode and the OpenAI key', async () => {
    const { open } = setup('linux');
    await (await open()).update({ engine: 'gemini', pilotMode: 'realtime', apiKey: 'openai', geminiApiKey: 'google' });
    const restored = await open();
    expect(restored.get()).toMatchObject({ engine: 'gemini', pilotMode: 'realtime', hasGeminiApiKey: true });
    expect(restored.get().geminiLiveTranscription).toBeFalsy();
    await restored.update({ geminiLiveTranscription: true });
    expect((await open()).get()).toMatchObject({ geminiLiveTranscription: true, openaiLiveTranscription: false });
    expect(restored.apiKey('gemini')).toBe('google');
    expect(restored.apiKey()).toBe('openai');
  });
  it('rejects Linux basic_text even when Electron reports encryption available', async () => {
    const { open, crypto } = setup('linux');
    crypto.getSelectedStorageProvider = () => 'basic_text';
    const store = await open();
    await expect(store.update({ apiKey: 'test-secret' })).rejects.toThrow('Secure storage');
  });
  it.each(['{not json', 'null', '[]', '"text"'])('falls back to defaults and saves through the daemon after corrupt legacy settings (%s)', async content => {
    const { open, directory, save } = setup();
    writeFileSync(path.join(directory, 'dictation.json'), content);
    const store = await open();
    expect(store.get()).toMatchObject({ engine: 'apple', openaiLiveTranscription: false });
    expect((await store.update({ engine: 'openai' })).engine).toBe('openai');
    expect(save).toHaveBeenLastCalledWith({ engine: 'openai', pilotEnabled: true, pilotMode: 'apple', openaiLiveTranscription: false });
  });
});
