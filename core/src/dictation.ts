/** Desktop-local preferences; credentials never enter shared app snapshots. */
export type DictationEngine = 'apple' | 'openai';
export interface DictationSettings {
  engine: DictationEngine;
  pilotRealtime?: boolean;
  openaiLiveTranscription: boolean;
  appleAvailable: boolean;
  hasApiKey: boolean;
  secureStorageAvailable: boolean;
}
export interface DictationSettingsInput {
  engine?: DictationEngine;
  pilotRealtime?: boolean;
  openaiLiveTranscription?: boolean;
  /** null removes the saved credential. Omit to preserve it. */
  apiKey?: string | null;
}
