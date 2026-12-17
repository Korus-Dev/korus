import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDictationSpeechPreparer, createDictationSpeechStarter } from '../dictation-routing';

vi.mock('@korus-dev/agent-ui-sdk/electron', () => ({ startAppleSpeechSession: vi.fn(), startOpenAISpeechSession: vi.fn(), prepareOpenAISpeechSession: vi.fn() }));
describe('dictation engine routing', () => {
  it('reads preferences per recording and supplies credentials only to OpenAI, retaining SDK session ownership', async () => {
    let engine = 'apple';
    const session = { append: vi.fn(), stop: vi.fn(), cancel: vi.fn() };
    const apple = vi.fn().mockResolvedValue(session);
    const openai = vi.fn().mockResolvedValue(session);
    const apiKey = vi.fn(() => 'test-secret');
    const start = createDictationSpeechStarter({ get: () => ({ engine }), apiKey }, { apple, openai });
    const input = { sessionId: 'recording', sampleRate: 24000 };
    const onEvent = vi.fn();
    const options = { signal: new AbortController().signal, assetsPath: '/sdk/assets' };
    expect(await start(input, onEvent, options)).toBe(session);
    expect(apple).toHaveBeenCalledWith(input, onEvent, options);
    expect(apiKey).not.toHaveBeenCalled();
    engine = 'openai';
    expect(await start(input, onEvent, options)).toBe(session);
    expect(openai).toHaveBeenCalledWith(input, onEvent, { signal: options.signal, apiKey: 'test-secret', model: 'gpt-transcribe' });
    expect(apple).toHaveBeenCalledTimes(1);
  });
  it('routes Pilot speech independently of simultaneous composer dictation', async () => {
    const apple = vi.fn(), openai = vi.fn(), apiKey = vi.fn(() => 'test-key');
    let pilotMode = 'apple', engine = 'openai';
    const start = createDictationSpeechStarter({ get: () => ({ engine, pilotMode, pilotEnabled: true }), apiKey }, { apple, openai });
    const pilot = { sessionId: 'pilot-mic', sampleRate: 24000 };
    const listener = vi.fn();
    await start(pilot, listener);
    expect(apple).toHaveBeenCalledOnce();
    expect(apiKey).not.toHaveBeenCalled();
    await start({ ...pilot, sessionId: 'composer' }, listener);
    expect(openai).toHaveBeenCalledOnce();
    engine = 'apple';
    pilotMode = 'openai';
    await start(pilot, listener);
    expect(openai).toHaveBeenLastCalledWith(pilot, listener, expect.objectContaining({ apiKey: 'test-key' }));
    pilotMode = 'realtime';
    await expect(start(pilot, listener)).rejects.toThrow('Pilot');
  });
  it('pins the engine during preparation and starts Apple only with the actual microphone rate', async () => {
    let engine = 'apple';
    const session = { append: vi.fn(), stop: vi.fn(), cancel: vi.fn() };
    const apple = vi.fn().mockResolvedValue(session);
    const openai = vi.fn();
    const apiKey = vi.fn(() => 'test-secret');
    const prepare = createDictationSpeechPreparer({ get: () => ({ engine }), apiKey }, { apple, openai });
    const input = { sessionId: 'recording', locale: 'fr-FR' };
    const onEvent = vi.fn();
    const options = { signal: new AbortController().signal, assetsPath: '/sdk/assets' };
    const prepared = await prepare(input, onEvent, options);
    expect(apple).not.toHaveBeenCalled();
    expect(apiKey).not.toHaveBeenCalled();
    engine = 'openai';
    expect(await prepared.start(48000)).toBe(session);
    expect(apple).toHaveBeenCalledExactlyOnceWith({ ...input, sampleRate: 48000 }, onEvent, options);
    expect(openai).not.toHaveBeenCalled();
  });
  it.each([[false, 'gpt-transcribe'], [true, 'gpt-live-transcribe']] as const)('prepares the selected OpenAI model (live=%s) with host-only credentials', async (openaiLiveTranscription, model) => {
    const prepared = { start: vi.fn(), cancel: vi.fn() };
    const apple = vi.fn(), openai = vi.fn().mockResolvedValue(prepared);
    const prepare = createDictationSpeechPreparer({ get: () => ({ engine: 'openai', openaiLiveTranscription }), apiKey: () => 'test-secret' }, { apple, openai });
    const input = { sessionId: 'recording', locale: 'en-US' };
    const onEvent = vi.fn();
    const signal = new AbortController().signal;
    expect(await prepare(input, onEvent, { signal, assetsPath: '/sdk/assets' })).toBe(prepared);
    expect(openai).toHaveBeenCalledExactlyOnceWith(input, onEvent, { signal, apiKey: 'test-secret', model });
    expect(apple).not.toHaveBeenCalled();
    const missingKey = createDictationSpeechPreparer({ get: () => ({ engine: 'openai' }), apiKey: () => undefined }, { apple, openai });
    await expect(missingKey(input, onEvent, { signal })).rejects.toThrow('Dictation settings');
    expect(openai).toHaveBeenCalledTimes(1);
  });
  it('requires a saved key without falling back to another engine', async () => {
    const apple = vi.fn(), openai = vi.fn();
    const start = createDictationSpeechStarter({ get: () => ({ engine: 'openai' }), apiKey: () => undefined }, { apple, openai });
    await expect(start({ sessionId: 'recording', sampleRate: 24000 }, vi.fn())).rejects.toThrow('Dictation settings');
    expect(apple).not.toHaveBeenCalled();
    expect(openai).not.toHaveBeenCalled();
  });
});

describe('Google dictation', () => {
  function fixture(live = true) {
    const sent: Record<string, any>[] = [];
    const socket = Object.assign(new EventTarget(), {
      send: (data: string) => sent.push(JSON.parse(data)), close: vi.fn(), bufferedAmount: 0,
    });
    const connect = vi.fn(function (_url: string) { return socket; });
    vi.stubGlobal('WebSocket', connect);
    const emit = (frame: unknown) => socket.dispatchEvent(new MessageEvent('message', {
      data: new TextEncoder().encode(JSON.stringify(frame)).buffer,
    }));
    const onEvent = vi.fn();
    const apiKey = vi.fn((provider?: string) => provider === 'gemini' ? 'google-only' : undefined);
    const settings = { get: () => ({ engine: 'gemini', geminiLiveTranscription: live, pilotMode: 'realtime', pilotEnabled: true }), apiKey };
    const input = { sessionId: 'composer', sampleRate: 48000 };
    const controller = new AbortController();
    return { sent, socket, connect, emit, onEvent, settings, input, controller };
  }

  afterEach(() => vi.unstubAllGlobals());

  it('defaults to basic speech-to-text, uploads one WAV only on stop and never uploads cancelled audio', async () => {
    const { settings, input, connect, onEvent } = fixture(false);
    const fetch = vi.fn().mockResolvedValue(Response.json({ status: 'completed', steps: [
      { type: 'model_output', content: [{ type: 'text', text: 'Open Settings.' }] },
    ] }));
    vi.stubGlobal('fetch', fetch);
    const start = createDictationSpeechStarter({ ...settings, get: () => ({ engine: 'gemini', openaiLiveTranscription: true }) });
    const chunk = new Float32Array(4800).fill(0.25).buffer;
    const cancelled = start(input, onEvent);
    expect(connect).not.toHaveBeenCalled();
    const first = await cancelled;
    await first.append(chunk);
    await first.cancel();
    const second = await start(input, onEvent);
    await second.append(chunk);
    await second.append(chunk);
    expect(fetch).not.toHaveBeenCalled();
    expect(await second.stop()).toEqual({ text: 'Open Settings.' });
    expect(fetch).toHaveBeenCalledOnce();
    const [url, options] = fetch.mock.calls[0]!;
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(options.headers['x-goog-api-key']).toBe('google-only');
    const body = JSON.parse(options.body);
    expect(body).toMatchObject({ model: 'gemini-transcribe-1', store: false, input: [{ type: 'audio', mime_type: 'audio/wav' }] });
    const wav = Buffer.from(body.input[0].data, 'base64');
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt32LE(40)).toBe(6400);
    expect(wav.length).toBe(6444);
  });

  it('prepares transcription only, streams microphone PCM and drains the final words on stop', async () => {
    const { sent, socket, connect, emit, onEvent, settings, input, controller } = fixture();
    const prepared = createDictationSpeechPreparer(settings)({ sessionId: input.sessionId }, onEvent, { signal: controller.signal });
    expect(new URL(connect.mock.calls[0]![0]).searchParams.get('key')).toBe('google-only');
    socket.dispatchEvent(new Event('open'));
    expect(sent[0]?.setup).toMatchObject({ model: 'models/gemini-transcribe-live-1', generationConfig: { responseModalities: ['TEXT'] } });
    expect(sent[0]?.setup).not.toHaveProperty('tools');
    emit({ setupComplete: {} });
    const recording = await (await prepared).start(input.sampleRate);
    await recording.append(new Float32Array(4800).fill(0.25).buffer);
    expect(sent[1]?.realtimeInput.activityStart).toEqual({});
    expect(Buffer.from(sent[2]?.realtimeInput.audio.data, 'base64')).toHaveLength(3200);
    emit({ serverContent: { inputTranscription: { text: 'Open ' } } });
    emit({ serverContent: { interimInputTranscription: { text: 'the' } } });
    expect(onEvent).toHaveBeenLastCalledWith({ type: 'transcript', sessionId: 'composer', finalText: 'Open ', partialText: 'the' });
    const result = recording.stop();
    expect(sent.at(-1)?.realtimeInput.activityEnd).toEqual({});
    emit({ serverContent: { inputTranscription: { text: 'Settings.' }, turnComplete: true } });
    expect(await result).toEqual({ text: 'Open Settings.' });
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('cancels a direct recording and discards late transcripts without sending Pilot commands', async () => {
    const { socket, emit, onEvent, settings, input, controller } = fixture();
    const started = createDictationSpeechStarter(settings)(input, onEvent, { signal: controller.signal });
    socket.dispatchEvent(new Event('open'));
    emit({ setupComplete: {} });
    const recording = await started;
    controller.abort();
    await recording.cancel();
    emit({ serverContent: { inputTranscription: { text: 'ignored' } } });
    expect(onEvent).not.toHaveBeenCalled();
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('finishes empty recordings locally and times out rather than inserting unfinished words', async () => {
    vi.useFakeTimers();
    try {
      for (const empty of [true, false]) {
        const { socket, emit, onEvent, settings, input } = fixture();
        const started = createDictationSpeechStarter(settings)(input, onEvent);
        socket.dispatchEvent(new Event('open'));
        emit({ setupComplete: {} });
        const recording = await started;
        if (!empty) {
          await recording.append(new Float32Array(4800).fill(0.25).buffer);
          emit({ serverContent: { interimInputTranscription: { text: 'unfinished' } } });
        }
        const result = recording.stop();
        if (empty) expect(socket.close).toHaveBeenCalledOnce();
        vi.advanceTimersByTime(30001);
        expect(await result).toEqual(empty ? { text: '' } : { text: '', error: expect.stringContaining('Google dictation') });
      }
    } finally { vi.useRealTimers(); }
  });

  it('fails closed on a missing Gemini key or a rejected handshake', async () => {
    const { connect, emit, onEvent, settings, input } = fixture();
    await expect(createDictationSpeechStarter({ ...settings, apiKey: () => undefined })(input, onEvent)).rejects.toThrow('Gemini API key');
    expect(connect).not.toHaveBeenCalled();
    const started = createDictationSpeechStarter(settings)(input, onEvent);
    emit({ error: { message: 'sensitive provider detail' } });
    await expect(started).rejects.toThrow('Google dictation');
    expect(JSON.stringify(onEvent.mock.calls)).not.toContain('sensitive');
  });
});
