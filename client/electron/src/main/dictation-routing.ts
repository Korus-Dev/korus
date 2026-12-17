import { prepareGeminiDictation } from './gemini-dictation';
import { pilotSpeechPrefix } from '@workspace/core/dictation';
import { prepareOpenAISpeechSession, startAppleSpeechSession, startOpenAISpeechSession, type NativeMainOptions } from '@korus-dev/agent-ui-sdk/electron';

type Preferences = { get(): { engine: string; openaiLiveTranscription?: boolean; geminiLiveTranscription?: boolean; pilotMode?: string; pilotEnabled?: boolean }; apiKey(provider?: 'openai' | 'gemini'): string | undefined };

function speechPreferences(settings: Preferences, sessionId: string) {
  const current = settings.get();
  if (!sessionId.startsWith(pilotSpeechPrefix)) return current;
  if (!current.pilotEnabled || (current.pilotMode !== 'apple' && current.pilotMode !== 'openai')) {
    throw new Error('Pilot speech is unavailable.');
  }
  return { engine: current.pilotMode, openaiLiveTranscription: false };
}

/** Select once at start; the SDK retains the returned session for append/stop/cancel. */
export function createDictationSpeechStarter(
  settings: Preferences,
  engines = { apple: startAppleSpeechSession, openai: startOpenAISpeechSession },
): typeof startAppleSpeechSession {
  return async (input, onEvent, options) => {
    const current = speechPreferences(settings, input.sessionId);
    if (current.engine === 'apple') return engines.apple(input, onEvent, options);
    if (current.engine === 'gemini') {
      const prepared = await prepareGeminiDictation(settings.apiKey('gemini'), input.sessionId, onEvent, current.geminiLiveTranscription, options?.signal);
      return prepared.start(input.sampleRate);
    }
    const apiKey = settings.apiKey();
    if (!apiKey) throw new Error('Add an OpenAI API key in Dictation settings before recording.');
    return engines.openai(input, onEvent, { apiKey, signal: options?.signal, model: current.openaiLiveTranscription ? 'gpt-live-transcribe' : 'gpt-transcribe' });
  };
}

/** Connect the selected service while the renderer opens the microphone; select the engine once. */
export function createDictationSpeechPreparer(
  settings: Preferences,
  engines = { apple: startAppleSpeechSession, openai: prepareOpenAISpeechSession },
): NonNullable<NativeMainOptions['prepareSpeechSession']> {
  return async (input, onEvent, options) => {
    const current = speechPreferences(settings, input.sessionId);
    if (current.engine === 'gemini') return prepareGeminiDictation(settings.apiKey('gemini'), input.sessionId, onEvent, current.geminiLiveTranscription, options?.signal);
    if (current.engine === 'apple') {
      return {
        start: sampleRate => engines.apple({ ...input, sampleRate }, onEvent, options),
        cancel: async () => {},
      };
    }
    const apiKey = settings.apiKey();
    if (!apiKey) throw new Error('Add an OpenAI API key in Dictation settings before recording.');
    return engines.openai(input, onEvent, { apiKey, signal: options?.signal, model: current.openaiLiveTranscription ? 'gpt-live-transcribe' : 'gpt-transcribe' });
  };
}
