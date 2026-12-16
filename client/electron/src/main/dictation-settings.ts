import { readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { DictationSettings, DictationSettingsInput, SpeechPreferences, SpeechSettings } from '@workspace/core/dictation';

type SecureStorage = {
  isEncryptionAvailable(): boolean;
  getSelectedStorageProvider?(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};

type Persistence = {
  load(): Promise<SpeechSettings | null>;
  save(settings: SpeechSettings): Promise<void>;
};

async function readLegacy(file: string) {
  try { return await readFile(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error('Unable to read dictation settings.');
  }
}

function preferences(saved: Partial<SpeechPreferences> & { pilotRealtime?: boolean }, apple: boolean): SpeechPreferences {
  const fallback = apple ? 'apple' : 'openai';
  const mode = saved.pilotMode ?? (saved.pilotRealtime === true ? 'realtime' : fallback);
  return {
    engine: saved.engine === 'openai' ? 'openai' : fallback,
    pilotMode: mode === 'realtime' || mode === 'openai' ? mode : fallback,
    pilotEnabled: saved.pilotEnabled !== false,
    ...(saved.pilotIntroSeen === true && { pilotIntroSeen: true }),
    openaiLiveTranscription: saved.openaiLiveTranscription === true,
  };
}

export class DictationSettingsStore {
  private pending = Promise.resolve();

  private constructor(
    private readonly storage: SecureStorage,
    private readonly platform: string,
    private readonly persistence: Persistence,
    private current: SpeechSettings,
  ) {}

  static async open(directory: string, storage: SecureStorage, platform: string, persistence: Persistence) {
    const saved = await persistence.load();
    if (saved) return new DictationSettingsStore(storage, platform, persistence, saved);

    // Import once, keeping the OS-encrypted bytes opaque even when the keychain is locked.
    const configFile = path.join(directory, 'dictation.json');
    const keyFile = path.join(directory, 'dictation-openai-key.bin');
    const [config, key] = await Promise.all([readLegacy(configFile), readLegacy(keyFile)]);
    let legacy;
    try { legacy = config && JSON.parse(config.toString('utf8')); } catch { /* Use defaults for malformed legacy JSON. */ }
    const initial: SpeechSettings = preferences(legacy ?? {}, platform === 'darwin');
    if (key?.length) initial.encryptedApiKey = key.toString('base64');
    if (config || key) {
      await persistence.save(initial);
      // The daemon copy is authoritative even if the old profile is read-only.
      if (config) await unlink(configFile).catch(() => undefined);
      if (key) await unlink(keyFile).catch(() => undefined);
    }
    return new DictationSettingsStore(storage, platform, persistence, initial);
  }

  private secure(): boolean {
    return this.storage.isEncryptionAvailable() && !(this.platform === 'linux' && this.storage.getSelectedStorageProvider?.() === 'basic_text');
  }
  preferences(): SpeechPreferences {
    return preferences(this.current, this.platform === 'darwin');
  }
  get(): DictationSettings {
    return { ...this.preferences(), appleAvailable: this.platform === 'darwin', hasApiKey: !!this.current.encryptedApiKey, secureStorageAvailable: this.secure() };
  }
  update(input: DictationSettingsInput): Promise<DictationSettings> {
    const operation = this.pending.then(() => this.save(input));
    this.pending = operation.then(() => undefined, () => undefined);
    return operation;
  }
  private async save(input: DictationSettingsInput): Promise<DictationSettings> {
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => key !== 'pilotEnabled' && key !== 'pilotIntroSeen' && key !== 'pilotMode' && key !== 'engine' && key !== 'apiKey' && key !== 'openaiLiveTranscription')
      || (input.openaiLiveTranscription !== undefined && typeof input.openaiLiveTranscription !== 'boolean')
      || (input.pilotIntroSeen !== undefined && input.pilotIntroSeen !== true)
      || (input.pilotEnabled !== undefined && typeof input.pilotEnabled !== 'boolean')
      || (input.pilotMode !== undefined && !['apple', 'openai', 'realtime'].includes(input.pilotMode))
      || (input.engine !== undefined && input.engine !== 'apple' && input.engine !== 'openai')
      || (input.apiKey !== undefined && input.apiKey !== null && (typeof input.apiKey !== 'string' || !input.apiKey.trim() || input.apiKey.length > 4096))) throw new Error('Invalid dictation settings.');
    if ((input.engine === 'apple' || input.pilotMode === 'apple') && this.platform !== 'darwin') throw new Error('Apple Speech Analyzer is unavailable on this platform.');
    if (typeof input.apiKey === 'string' && !this.secure()) throw new Error('Secure storage is unavailable. Unlock your system keychain to save an API key.');
    const { apiKey, ...changes } = input;
    const next = { ...this.current, ...changes };
    if (typeof apiKey === 'string') next.encryptedApiKey = this.storage.encryptString(apiKey.trim()).toString('base64');
    else if (apiKey === null) delete next.encryptedApiKey;
    await this.persistence.save(next);
    this.current = next;
    return this.get();
  }
  apiKey(): string | undefined {
    if (!this.current.encryptedApiKey) return undefined;
    if (!this.secure()) throw new Error('Secure storage is unavailable. Unlock your system keychain.');
    try { return this.storage.decryptString(Buffer.from(this.current.encryptedApiKey, 'base64')); }
    catch { throw new Error('Unable to unlock the OpenAI API key. Save it again in Dictation settings.'); }
  }
}
