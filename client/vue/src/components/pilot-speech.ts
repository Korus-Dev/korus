import { pilotSpeechPrefix } from '@workspace/core/dictation';
import type { AppApi } from '@workspace/core/contracts';
import type { SpeechSessionOptions, StreamingTranscription } from '@korus-dev/agent-ui-sdk/host';

type Listeners = {
  level: (value: number) => void;
  started: () => void;
  expired: () => void;
  ended: () => void;
};

// Measure mono Float32 PCM in capture time. A stalled renderer must never
// turn a delayed microphone callback into a pause mid-command.
function createUtterance(options: SpeechSessionOptions, listeners: Listeners) {
  // Start conservatively until a few quiet samples establish the room level.
  let floor = 0.04;
  let voiced = 0;
  let quiet = 0;
  let buffered = 0;
  const leadIn: ArrayBuffer[] = [];
  return {
    options, leadIn, active: false, ended: false, expired: false,
    sample(audio: ArrayBuffer) {
      const samples = new Float32Array(audio);
      const duration = 1000 * samples.length / options.sampleRate;
      let energy = 0;
      for (const value of samples) energy += value * value;
      const level = Math.min(1, Math.sqrt(energy / samples.length) * 8);
      listeners.level(Math.max(0, level - floor));

      if (this.active) {
        buffered += duration;
        this.expired = buffered > 30_000;
        quiet = level < Math.max(0.035, floor * 1.8) ? quiet + duration : 0;
        this.ended = quiet >= 1100;
        return;
      }

      // Retain the first syllable without sending a long idle recording.
      leadIn.push(audio);
      buffered += duration;
      while (buffered > 600 && leadIn.length > 1) {
        buffered -= 1000 * leadIn.shift()!.byteLength / Float32Array.BYTES_PER_ELEMENT / options.sampleRate;
      }
      if (level < Math.max(0.055, floor * 3)) {
        voiced = Math.max(0, voiced - duration);
        floor += 0.25 * (Math.min(level, 0.08) - floor);
      } else {
        voiced += duration;
        this.active = voiced >= 180;
      }
    },
  };
}

// Keep the SDK recorder local between turns. Its ordered append calls
// drain pending audio before stop, even when native startup takes time.
export function pilotSpeech(native: StreamingTranscription, listeners: Listeners): StreamingTranscription {
  let current: ReturnType<typeof createUtterance> | undefined;
  return {
    // Keep the SDK's recorder IDs local while the host routes Pilot separately from the composer.
    onEvent: listener => native.onEvent(event => {
      if (event.sessionId.startsWith(pilotSpeechPrefix)) listener({ ...event, sessionId: event.sessionId.slice(pilotSpeechPrefix.length) });
    }),
    async start(options) {
      current = createUtterance(options, listeners);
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
        if (turn.ended && current === turn) current = createUtterance(turn.options, listeners);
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

// One SDK capture feeds server VAD for the full lifetime of the Realtime window.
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
