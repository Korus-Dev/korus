import { createUtterance } from '@workspace/core/pilot-utterance';
import { pilotSpeechPrefix } from '@workspace/core/dictation';
import type { AppApi } from '@workspace/core/contracts';
import type { SpeechSessionOptions, StreamingTranscription } from '@korus-dev/agent-ui-sdk/host';

type Listeners = {
  level: (value: number) => void;
  started: () => void;
  expired: () => void;
  ended: () => void;
};

// Keep the SDK recorder local between turns. Its ordered append calls
// drain pending audio before stop, even when native startup takes time.
export function pilotSpeech(native: StreamingTranscription, listeners: Listeners): StreamingTranscription {
  let current: ReturnType<typeof createUtterance<SpeechSessionOptions>> | undefined;
  return {
    // Keep the SDK's recorder IDs local while the host routes Pilot separately from the composer.
    onEvent: listener => native.onEvent(event => {
      if (event.sessionId.startsWith(pilotSpeechPrefix)) listener({ ...event, sessionId: event.sessionId.slice(pilotSpeechPrefix.length) });
    }),
    async start(options) {
      current = createUtterance(options, listeners.level);
    },
    async append(id, audio) {
      const turn = current;
      if (!turn || turn.options.sessionId !== id || turn.ended) return;
      const expired = turn.expired;
      const active = turn.active;
      turn.sample(audio);
      // Discard the whole command. Keep measuring locally until the room is quiet.
      if (turn.expired) {
        if (!expired) {
          listeners.expired();
          await native.cancel(pilotSpeechPrefix + id);
        }
        if (turn.ended && current === turn) current = createUtterance(turn.options, listeners.level);
        return;
      }
      if (!turn.active) return;
      if (!active) {
        listeners.started();
        await native.start({ ...turn.options, sessionId: pilotSpeechPrefix + id });
        for (const chunk of turn.leadIn) {
          if (current !== turn) return;
          await native.append(pilotSpeechPrefix + id, chunk);
        }
        turn.leadIn.length = 0;
      } else {
        await native.append(pilotSpeechPrefix + id, audio);
        if (turn.ended && current === turn) listeners.ended();
      }
    },
    async stop(id) {
      if (current?.options.sessionId !== id || !current.active || current.expired) return { text: '' };
      return native.stop(pilotSpeechPrefix + id);
    },
    async cancel(id) {
      if (current?.options.sessionId !== id) return;
      const { active, expired } = current;
      current = undefined;
      if (active && !expired) await native.cancel(pilotSpeechPrefix + id);
    },
  };
}

// One SDK capture streams audio for the full lifetime of the Realtime window.
export function realtimeSpeech(send: AppApi['pilotRealtime']): StreamingTranscription {
  let sampleRate = 0;
  return {
    onEvent: () => () => {},
    start: async options => { sampleRate = options.sampleRate; },
    append: (_id, audio) => send({ type: 'audio', audio, sampleRate }),
    stop: async () => ({ text: '' }),
    cancel: async () => {},
  };
}
