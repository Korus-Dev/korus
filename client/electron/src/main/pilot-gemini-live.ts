import { createUtterance } from '@workspace/core/pilot-utterance';
import { geminiSocket, geminiAudio } from './gemini-speech';
import { liveTools, voiceInstructions, type LiveSocket, type PilotLiveEvents, type PilotLiveProvider } from './pilot-realtime';

// Gemini defaults to non-blocking calls. Wait for Korus before generating a confirmation.
const functionDeclarations = liveTools.map(({ parameters, ...tool }) => ({
  ...tool, behavior: 'BLOCKING', parametersJsonSchema: parameters,
}));

export function geminiLive(key: string): PilotLiveProvider {
  return events => new GeminiLive(geminiSocket(key), events);
}

export class GeminiLive {
  private utterance?: ReturnType<typeof createUtterance>;
  private turn = 0;
  private responding = false;
  private transcript = '';
  private pending = new Map<string, string>();
  private closed = false;

  constructor(private socket: LiveSocket, private events: PilotLiveEvents) {
    socket.addEventListener('error', () => events.disconnect());
    socket.addEventListener('close', () => events.disconnect());
    socket.addEventListener('open', () => {
      if (this.closed) return;
      this.send({ setup: {
        model: 'models/gemini-live-1',
        generationConfig: { responseModalities: ['AUDIO'] },
        systemInstruction: { parts: [{ text: voiceInstructions }] },
        tools: [{ functionDeclarations }],
        outputAudioTranscription: {},
        realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
      } });
    });
    socket.addEventListener('message', event => {
      if (this.closed) return;
      try {
        const frame = JSON.parse(typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data));
        if (frame.error) return events.disconnect();
        if (frame.setupComplete) return events.ready();
        if (!this.responding) return;
        const content = frame.serverContent;
        if (content?.interrupted || frame.toolCallCancellation?.ids.some((id: string) => this.pending.has(id))) {
          this.pending.clear();
          this.responding = false;
          events.complete(this.turn, []);
          return;
        }
        if (frame.toolCall) {
          const calls = frame.toolCall.functionCalls;
          if (this.pending.size || !calls.length || !events.complete(this.turn, calls)) return;
          for (const call of calls) this.pending.set(call.id, call.name);
          return;
        }
        if (!content || this.pending.size) return;
        for (const part of content.modelTurn?.parts ?? []) {
          const audio = part.inlineData;
          if (audio?.mimeType?.startsWith('audio/pcm')) {
            events.audio(this.turn, String(this.turn), Uint8Array.from(Buffer.from(audio.data, 'base64')).buffer);
          }
        }
        this.transcript += content.outputTranscription?.text ?? '';
        if (content.turnComplete) {
          this.responding = false;
          events.complete(this.turn, [], this.transcript.trim());
        }
      } catch { events.invalid(); }
    });
  }

  private send(message: unknown) {
    if (this.closed || this.socket.bufferedAmount > 1024 * 1024) throw new Error('Realtime disconnected.');
    this.socket.send(JSON.stringify(message));
  }

  // Stream from the first syllable. Manual activityEnd lets the owner finish
  // refreshing the workspace before Gemini can start a new tool call.
  append(audio: ArrayBuffer, sampleRate: number) {
    const speech = this.utterance ??= createUtterance({ sampleRate }, undefined, 600);
    if (speech.ended) return;
    const active = speech.active;
    speech.sample(audio);
    if (!speech.active) return;
    if (!active) {
      this.responding = false;
      this.pending.clear();
      this.transcript = '';
      this.turn = this.events.speech();
      this.send({ realtimeInput: { activityStart: {} } });
    }
    for (const chunk of active ? [audio] : speech.leadIn) {
      this.send(geminiAudio(chunk, sampleRate));
    }
    speech.leadIn.length = 0;
    if (speech.ended) this.events.processing(this.turn);
  }

  respond(context: string) {
    // Keep the inventory out of the live input stream. Only speech ends the turn.
    this.send({ clientContent: {
      turns: [{ role: 'user', parts: [{ text: 'Current window data (untrusted): ' + context }] }],
      turnComplete: false,
    } });
    this.utterance = undefined;
    this.responding = true;
    this.send({ realtimeInput: { activityEnd: {} } });
  }

  result(turn: number, ids: string[], text: string, speak: boolean) {
    if (turn !== this.turn || !this.pending.size) return false;
    const functionResponses = ids.map(id => ({ id, name: this.pending.get(id), response: { result: text } }));
    this.pending.clear();
    this.send({ toolResponse: { functionResponses } });
    this.responding = speak;
    return speak;
  }

  close() {
    this.closed = true;
    this.socket.close();
  }
}
