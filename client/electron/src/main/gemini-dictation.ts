import type { PreparedSpeechSession, SpeechSessionEvent, SpeechTranscriptionResult } from '@korus-dev/agent-ui-sdk/host';
import { geminiAudio, geminiSocket } from './gemini-speech';
import { z } from 'zod';
import { deferred, pcm } from './speech-stream';

const failure = 'Google dictation failed. Check your Gemini API key and connection.';

export async function prepareGeminiDictation(
  key: string | undefined, sessionId: string, publish: (event: SpeechSessionEvent) => void,
  live = false, signal?: AbortSignal,
): Promise<PreparedSpeechSession> {
  if (!key) throw new Error('Add a Gemini API key in Dictation settings before recording.');
  signal?.throwIfAborted();
  if (!live) return recordedDictation(key, signal);
  const socket = geminiSocket(key);
  const ready = deferred<void>();
  const done = deferred<SpeechTranscriptionResult>();
  let phase: 'connecting' | 'ready' | 'recording' | 'stopping' | 'closed' = 'connecting';
  let text = '';
  let timer = setTimeout(() => fail(), 15000);

  function finish(result: SpeechTranscriptionResult) {
    if (phase === 'closed') return;
    phase = 'closed';
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    ready.reject(new Error(result.error ?? 'Speech recording cancelled.'));
    done.resolve(result);
    socket.close();
  }
  function fail() {
    if (phase === 'closed') return;
    finish({ text: '', error: failure });
    publish({ type: 'error', sessionId, error: failure });
  }
  async function cancel() { finish({ text: '' }); }
  function send(frame: unknown) {
    try {
      if (socket.bufferedAmount > 1024 * 1024) return fail();
      socket.send(JSON.stringify(frame));
    } catch { fail(); }
  }

  signal?.addEventListener('abort', cancel, { once: true });
  socket.addEventListener('error', fail);
  socket.addEventListener('close', fail);
  socket.addEventListener('open', () => {
    if (phase !== 'connecting') return;
    send({ setup: {
      model: 'models/gemini-transcribe-live-1',
      generationConfig: { responseModalities: ['TEXT'] },
      realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
      inputAudioTranscription: {},
    } });
  });
  socket.addEventListener('message', event => {
    if (phase === 'closed') return;
    try {
      const frame = JSON.parse(typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data));
      if (frame.error) return fail();
      if (frame.setupComplete && phase === 'connecting') {
        clearTimeout(timer);
        phase = 'ready';
        return ready.resolve();
      }
      const content = frame.serverContent;
      if (!content || (phase !== 'recording' && phase !== 'stopping')) return;
      // Verbatim final segments append. Interim hypotheses replace one another.
      if (content.inputTranscription || content.interimInputTranscription) {
        const final = content.inputTranscription?.text ?? '';
        const partialText = content.interimInputTranscription?.text ?? '';
        if (typeof final !== 'string' || typeof partialText !== 'string') return fail();
        text += final;
        publish({ type: 'transcript', sessionId, finalText: text, partialText });
      }
      if (phase === 'stopping' && (content.turnComplete || content.generationComplete)) finish({ text: text.trim() });
    } catch { fail(); }
  });

  await ready.promise;
  return {
    cancel,
    async start(rate) {
      if (phase !== 'ready') throw new Error('Speech session is unavailable.');
      phase = 'recording';
      let hasAudio = false;
      return {
        cancel,
        async append(audio) {
          if (phase !== 'recording') throw new Error('Speech session is no longer recording.');
          if (!hasAudio) {
            send({ realtimeInput: { activityStart: {} } });
            hasAudio = true;
          }
          send(geminiAudio(audio, rate));
        },
        stop() {
          if (!hasAudio) finish({ text: '' });
          else if (phase === 'recording') {
            phase = 'stopping';
            timer = setTimeout(() => fail(), 30000);
            send({ realtimeInput: { activityEnd: {} } });
          }
          return done.promise;
        },
      };
    },
  };
}

const transcript = z.object({
  status: z.literal('completed'),
  steps: z.array(z.object({
    type: z.literal('model_output'),
    content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
  })),
});

function recordedDictation(key: string, signal?: AbortSignal): PreparedSpeechSession {
  const controller = new AbortController();
  const chunks: Buffer[] = [];
  const cancel = async () => { controller.abort(); chunks.length = 0; };
  signal?.addEventListener('abort', cancel, { once: true });
  return {
    cancel,
    async start(rate) {
      controller.signal.throwIfAborted();
      return {
        cancel,
        async append(audio) {
          controller.signal.throwIfAborted();
          chunks.push(pcm(audio, rate, 16000));
        },
        async stop() {
          if (!chunks.length || controller.signal.aborted) return { text: '' };
          const data = wav(chunks).toString('base64');
          chunks.length = 0;
          try {
            const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
              method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
              body: JSON.stringify({ model: 'gemini-transcribe-1', store: false, input: [{ type: 'audio', mime_type: 'audio/wav', data }] }),
            });
            if (!response.ok) throw new Error(failure);
            const { steps } = transcript.parse(await response.json());
            controller.signal.throwIfAborted();
            return { text: steps.flatMap(step => step.content.map(part => part.text)).join('').trim() };
          } catch {
            return controller.signal.aborted ? { text: '' } : { text: '', error: failure };
          } finally { signal?.removeEventListener('abort', cancel); }
        },
      };
    },
  };
}

// Inline mono, 16-bit, 16 kHz PCM. No file or persistent upload is needed.
function wav(chunks: Buffer[]) {
  const header = Buffer.alloc(44);
  const size = chunks.reduce((bytes, chunk) => bytes + chunk.length, 0);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + size, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(size, 40);
  return Buffer.concat([header, ...chunks]);
}
