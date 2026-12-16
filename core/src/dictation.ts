/** Desktop-local preferences; credentials never enter shared app snapshots. */
export type DictationEngine = 'apple' | 'openai';
export type PilotMode = DictationEngine | 'realtime';
export const pilotSpeechPrefix = 'pilot-';

export interface SpeechPreferences {
  engine: DictationEngine;
  pilotEnabled: boolean;
  pilotIntroSeen?: true;
  pilotMode: PilotMode;
  openaiLiveTranscription: boolean;
}

/** Private to the local daemon and Electron main. Only Electron can decrypt the credential. */
export interface SpeechSettings extends SpeechPreferences {
  encryptedApiKey?: string;
}

export interface DictationSettings extends SpeechPreferences {
  appleAvailable: boolean;
  hasApiKey: boolean;
  secureStorageAvailable: boolean;
}
export interface DictationSettingsInput {
  engine?: DictationEngine;
  pilotEnabled?: boolean;
  pilotIntroSeen?: true;
  pilotMode?: PilotMode;
  openaiLiveTranscription?: boolean;
  /** null removes the saved credential. Omit to preserve it. */
  apiKey?: string | null;
}
