import { expect, it, vi } from 'vitest';
import { OpenAIRealtime } from '../pilot-openai-realtime';
import { RealtimePilot } from '../pilot-realtime';
import { GeminiLive } from '../pilot-gemini-live';
import { logMain } from '../log';

vi.mock('../log', () => ({ logMain: vi.fn() }));

function transport() {
  const sent: Record<string, any>[] = [];
  const socket = Object.assign(new EventTarget(), {
    send: (data: string) => sent.push(JSON.parse(data)), close: vi.fn(), bufferedAmount: 0,
  });
  const emit = (data: unknown) => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  const notify = vi.fn();
  return { socket, sent, emit, notify };
}

function setup(audible = true) {
  const { socket, sent, emit, notify } = transport();
  const pilot = new RealtimePilot(events => new OpenAIRealtime(socket, events), notify, () => audible);
  let number = 0;
  emit({ type: 'session.created' });
  emit({ type: 'session.updated' });
  const turn = (workspace = 'Marketing') => {
    pilot.append(new Float32Array(4800).fill(0.25).buffer, 48000);
    emit({ type: 'input_audio_buffer.speech_started' });
    const pending = pilot.interpret(++number, JSON.stringify({ current: { workspace } }));
    emit({ type: 'input_audio_buffer.committed', item_id: 'speech-' + number });
    emit({ type: 'response.created', response: { id: 'r' + number, metadata: { turn: String(number) } } });
    return pending;
  };
  const done = (args: unknown, call_id = 'a', status = 'completed') => emit({ type: 'response.done', response: {
    id: 'r' + number, status, output: [{ type: 'function_call', name: 'pilot', call_id, arguments: JSON.stringify(args) }],
  } });
  return { pilot, socket, emit, sent, turn, done, notify };
}

it('streams PCM, validates one completed batch and binds results to the right turn across follow-ups', async () => {
  const { pilot, sent, turn, done, emit } = setup();
  await pilot.ready;
  const first = turn();
  expect(Buffer.from(sent[1]!.audio, 'base64')).toHaveLength(4800);
  expect(sent.at(-1)?.response.instructions).toContain('Marketing');
  emit({ type: 'response.function_call_arguments.done', arguments: '{}' });
  done({ calls: [{ tool: 'settings' }] });
  expect(await first).toStrictEqual([{ tool: 'settings', workspace: '', color: '', agent: '', repository: '', mission: '', engine: '', model: '', text: '' }]);
  pilot.result(1, 'Opened Settings.');
  expect(sent.at(-2)?.item).toMatchObject({ type: 'function_call_output', call_id: 'a', output: 'Opened Settings.' });
  const second = turn('Mobile');
  expect(sent.at(-1)?.response.instructions).toContain('Mobile');
  done({ calls: [{ tool: 'message', text: 'replay' }] });
  done({ calls: [{ tool: 'activity', workspace: 'Mobile' }] }, 'b');
  expect(await second).toMatchObject([{ tool: 'activity', workspace: 'Mobile' }]);
  pilot.close();
});

it.each([
  { calls: [{ tool: 'settings' }, { tool: 'shell' }] },
  { calls: [{ tool: 'message', text: 1 }] },
  { calls: [{ tool: 'createAgent', path: '/tmp' }] },
])('rejects an entire malformed batch without leaking provider details', async args => {
  const { turn, done, socket } = setup();
  const pending = turn();
  done(args);
  await expect(pending).rejects.toThrow('invalid');
  expect(socket.close).toHaveBeenCalledOnce();
});

it('settles a pending turn quietly on close and ignores late actions', async () => {
  const { pilot, turn, done, notify } = setup();
  const pending = turn();
  pilot.close();
  done({ calls: [{ tool: 'settings' }] });
  await expect(pending).resolves.toEqual([]);
  expect(notify).not.toHaveBeenCalledWith({ type: 'disconnected' });
});

it('still rejects an incomplete provider response', async () => {
  const { turn, done } = setup();
  const pending = turn();
  done({ calls: [{ tool: 'settings' }] }, 'a', 'incomplete');
  await expect(pending).rejects.toThrow('invalid action');
});

it('honors a spoken stop without dispatching an action and fails closed on provider errors', async () => {
  const { pilot, turn, emit } = setup();
  const pending = turn();
  emit({ type: 'response.done', response: { id: 'r1', status: 'completed', output: [
    { type: 'function_call', name: 'stop_listening', call_id: 'stop', arguments: '{}' },
  ] } });
  expect(await pending).toBeNull();
  pilot.close();
  const next = setup();
  const active = next.turn();
  next.emit({ type: 'error', error: { message: 'private data' } });
  await expect(active).rejects.toThrow(/^Realtime disconnected/);
  expect(() => next.turn()).toThrow('disconnected');
});

it('rejects parallel batches as a unit without ending the conversation or retrying the command', async () => {
  const { pilot, turn, emit, done, sent } = setup();
  const pending = turn();
  emit({ type: 'response.done', response: { id: 'r1', status: 'completed', output: ['a', 'b'].map(call_id => ({
    type: 'function_call', name: 'pilot', call_id, arguments: JSON.stringify({ calls: [{ tool: 'message', text: 'Hello' }] }),
  })) } });
  expect(await pending).toMatchObject([{ tool: 'ask' }]);
  pilot.result(1, 'No changes made.');
  expect(sent.slice(-3,-1).map(event => event.item.call_id)).toStrictEqual(['a', 'b']);
  const next = turn();
  done({ calls: [{ tool: 'context' }] }, 'c');
  expect(await next).toMatchObject([{ tool: 'context' }]);
  pilot.close();
});

it('uses native turn detection, streams a reply during capture and drops interrupted actions and late audio', async () => {
  const { pilot, emit, sent, turn, notify, done } = setup();
  expect(sent[0]?.session.audio.input.turn_detection).toMatchObject({ type: 'server_vad', interrupt_response: true });
  const first = turn();
  expect(sent.map(event => event.type)).not.toContain('input_audio_buffer.commit');
  emit({ type: 'response.output_audio.delta', response_id: 'r1', item_id: 'voice', delta: 'AQA=' });
  expect(notify).toHaveBeenCalledWith({ type: 'audio', item: 'voice', pcm: expect.any(ArrayBuffer) });
  const second = turn('Mobile');
  expect(await first).toEqual([]);
  pilot.truncate('voice', 0);
  expect(sent.at(-1)).toMatchObject({ type: 'conversation.item.truncate', item_id: 'voice', audio_end_ms: 0 });
  emit({ type: 'response.output_audio.delta', response_id: 'r1', item_id: 'voice', delta: 'AQA=' });
  emit({ type: 'response.done', response: { id: 'r1', status: 'completed', output: [
    { type: 'function_call', name: 'pilot', call_id: 'late', arguments: '{"calls":[{"tool":"settings"}]}' },
  ] } });
  expect(notify.mock.calls.filter(([e]) => e.type === 'audio')).toHaveLength(1);
  done({ calls: [{ tool: 'activity' }] });
  expect(await second).toMatchObject([{ tool: 'activity' }]);
  pilot.result(2, 'Mobile is idle.');
  expect(sent.at(-1)?.response).toMatchObject({
    tool_choice: 'none', output_modalities: ['audio'],
    input: [
      { type: 'item_reference', id: 'speech-2' },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Mobile is idle.' }] },
    ],
  });
  expect(() => pilot.result(2, 'Duplicate')).toThrow();
  pilot.close();
});

it('allows an ordinary conversational answer without executing a tool', async () => {
  const { pilot, emit, turn, notify } = setup();
  const pending = turn();
  emit({ type: 'response.done', response: { id: 'r1', status: 'completed', output: [
    { type: 'message', content: [{ type: 'output_audio', transcript: 'Hello!' }] },
  ] } });
  expect(notify).toHaveBeenCalledWith({ type: 'caption', text: 'Hello!' });
  expect(await pending).toEqual([]);
  pilot.close();
});

it('keeps muted replies silent and waits for fresh context when speech finishes first', async () => {
  const { pilot, sent, notify, emit } = setup(false);
  emit({ type: 'input_audio_buffer.speech_started' });
  emit({ type: 'input_audio_buffer.committed' });
  expect(sent).toHaveLength(1);
  const pending = pilot.interpret(1, 'Mobile');
  expect(sent.at(-1)?.response.output_modalities).toEqual(['text']);
  emit({ type: 'response.created', response: { id: 'r1', metadata: { turn: '1' } } });
  emit({ type: 'response.output_audio.delta', response_id: 'r1', item_id: 'voice', delta: 'AQA=' });
  expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'audio' }));
  emit({ type: 'response.output_text.done', response_id: 'r1', text: 'Hello!' });
  expect(notify).toHaveBeenCalledWith({ type: 'caption', text: 'Hello!' });
  emit({ type: 'response.done', response: { id: 'r1', status: 'completed', output: [] } });
  expect(await pending).toEqual([]);
  pilot.close();
});

it('returns a late tool result to the conversation without speaking over the next request', async () => {
  const { pilot, sent, turn, done } = setup();
  const first = turn();
  done({ calls: [{ tool: 'settings' }] });
  await first;
  const second = turn();
  pilot.result(1, 'Opened Settings.');
  expect(sent.at(-1)?.item).toMatchObject({ call_id: 'a', output: 'Opened Settings.' });
  done({ calls: [{ tool: 'workspaces' }] }, 'b');
  expect(await second).toMatchObject([{ tool: 'workspaces' }]);
  pilot.close();
});

function gemini() {
  const { socket, sent, emit, notify } = transport();
  const pilot = new RealtimePilot(events => new GeminiLive(socket, events), notify);
  socket.dispatchEvent(new Event('open'));
  emit({ setupComplete: {} });
  const append = (level: number, ms: number) => pilot.append(new Float32Array(48 * ms).fill(level).buffer, 48000);
  const call = (id: string, tool = 'activity') => emit({ toolCall: { functionCalls: [{ id, name: 'pilot', args: { calls: [{ tool }] } }] } });
  return { pilot, socket, sent, emit, notify, append, call };
}

it('streams Gemini speech immediately, waits for current context and returns a structured tool result once', async () => {
  vi.mocked(logMain).mockClear();
  const { pilot, sent, emit, notify, append } = gemini();
  await pilot.ready;
  expect(sent[0]?.setup).toMatchObject({ model: 'models/gemini-live-1', generationConfig: { responseModalities: ['AUDIO'] } });
  expect(sent[0]?.setup.tools[0].functionDeclarations).toMatchObject([
    { name: 'pilot', behavior: 'BLOCKING' }, { name: 'stop_listening', behavior: 'BLOCKING' },
  ]);
  append(0.2, 200);
  expect(notify).toHaveBeenCalledWith({ type: 'speech', turn: 1 });
  expect(sent[1]?.realtimeInput).toEqual({ activityStart: {} });
  expect(Buffer.from(sent[2]?.realtimeInput.audio.data, 'base64')).toHaveLength(6400);
  // Streaming has no per-utterance upload limit, even on a long request.
  for (let i = 0; i < 31; i++) append(0.2, 1000);
  append(0, 1200);
  expect(sent.some(m => m.realtimeInput?.activityEnd)).toBe(false);
  const decision = pilot.interpret(1, 'Current inventory');
  expect(sent.some(frame => frame.realtimeInput?.text)).toBe(false);
  expect(sent.at(-2)?.clientContent).toEqual({
    turnComplete: false, turns: [{ role: 'user', parts: [{ text: expect.stringContaining('Current inventory') }] }],
  });
  expect(sent.at(-1)?.realtimeInput).toEqual({ activityEnd: {} });
  emit({ toolCall: { functionCalls: [{ id: 'a', name: 'pilot', args: { calls: [{ tool: 'activity', workspace: 'Private' }] } }] } });
  expect(await decision).toMatchObject([{ tool: 'activity' }]);
  emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AQA=' } }] } } });
  expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'audio' }));
  pilot.result(1, 'No active agents.');
  expect(sent.at(-1)?.toolResponse.functionResponses).toEqual([{ name: 'pilot', id: 'a', response: { result: 'No active agents.' } }]);
  emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AQA=' } }] }, turnComplete: true } });
  expect(notify).toHaveBeenCalledWith({ type: 'audio', item: expect.any(String), pcm: expect.any(ArrayBuffer) });
  expect(notify).toHaveBeenLastCalledWith({ type: 'done' });
  expect(vi.mocked(logMain).mock.calls).toEqual([['pilot', 'Live tool request', { turn: 1, actions: ['activity'] }]]);
  pilot.close();
});

it('ignores stale Gemini calls on interruption and honors cancellation without replaying a result', async () => {
  const { pilot, sent, emit, append, call } = gemini();
  append(0.2, 200);
  const first = pilot.interpret(1, 'first');
  append(0, 1200);
  append(0.2, 200);
  expect(await first).toEqual([]);
  const next = pilot.interpret(2, 'second');
  call('old', 'settings');
  emit({ serverContent: { interrupted: true, turnComplete: true } });
  append(0, 1200);
  call('new');
  expect(await next).toMatchObject([{ tool: 'activity' }]);
  emit({ toolCallCancellation: { ids: ['new'] } });
  vi.useFakeTimers();
  try {
    pilot.result(2, 'Late');
    expect(sent.some(m => m.toolResponse)).toBe(false);
    vi.advanceTimersByTime(31000);
    append(0.2, 200);
    const last = pilot.interpret(3, 'third');
    append(0, 1200);
    emit({ toolCall: { functionCalls: [{ id: 'stop', name: 'stop_listening', args: {} }] } });
    expect(await last).toBeNull();
  } finally { pilot.close(); vi.useRealTimers(); }
});

it('handles binary Gemini frames, conversational captions, and malformed batches', async () => {
  vi.mocked(logMain).mockClear();
  const { pilot, socket, notify, append, call } = gemini();
  append(0.2, 200);
  const first = pilot.interpret(1, '{}');
  append(0, 1200);
  const data = new TextEncoder().encode(JSON.stringify({ serverContent: { outputTranscription: { text: 'Hello' }, turnComplete: true } })).buffer;
  socket.dispatchEvent(new MessageEvent('message', { data }));
  expect(await first).toEqual([]);
  expect(notify).toHaveBeenCalledWith({ type: 'caption', text: 'Hello' });
  expect(vi.mocked(logMain).mock.calls).toEqual([['pilot', 'Live reply without tools', { turn: 1 }]]);
  append(0.2, 200);
  const pending = pilot.interpret(2, '{}');
  append(0, 1200);
  call('bad', 'invalid');
  await expect(pending).rejects.toThrow('invalid action');
  expect(socket.close).toHaveBeenCalledOnce();
});
