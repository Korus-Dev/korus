import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StreamingTranscription } from '@korus-dev/agent-ui-sdk/host';
import { ref } from 'vue';
import PilotPanel from '../PilotPanel.vue';

const mic = vi.hoisted(() => ({
  start: vi.fn(), stop: vi.fn(), cancel: vi.fn(),
  stream: null as StreamingTranscription | null,
  nativeStart: vi.fn(), nativeCancel: vi.fn(), append: vi.fn(),
  error: null as null | { value: string | null },
  words: 'List workspaces',
}));
vi.mock('@korus-dev/agent-ui-sdk', async original => ({
  ...await original<typeof import('@korus-dev/agent-ui-sdk')>(),
  useHostCapabilities: () => ({ streamingTranscription: {
    start: mic.nativeStart, append: mic.append, cancel: mic.nativeCancel, stop: async () => ({ text: mic.words }),
  } }),
  useComposerVoice: ({ onTranscript, streamingTranscription }: import('@korus-dev/agent-ui-sdk').ComposerVoiceOptions) => {
    const isRecording = ref(false);
    mic.stream = streamingTranscription ?? null;
    mic.error = ref<string | null>(null);
    return {
      isRecording, isStarting: ref(false), isTranscribing: ref(false), audioLevel: ref(0),
      buttonDisabled: ref(false), error: mic.error, dispose: vi.fn(),
      toggle: async () => {
        mic.start();
        isRecording.value = true;
        await mic.stream!.start({ sessionId: 'mic', sampleRate: 16000 });
      },
      stop: async () => {
        mic.stop();
        isRecording.value = false;
        const result = await mic.stream!.stop('mic');
        await mic.stream!.cancel('mic');
        await onTranscript(result.text);
        return true;
      },
      cancel: async () => {
        isRecording.value = false;
        mic.cancel();
        await mic.stream!.cancel('mic');
      },
    };
  },
}));

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
async function sound(level: number, ms: number) {
  await flushPromises();
  for (let left = ms; left > 0; left -= 128) {
    const duration = Math.min(128, left);
    if (mic.stream) await mic.stream.append('mic', new Float32Array(16 * duration).fill(level / 8).buffer);
    await advance(duration);
  }
}
const run = vi.fn(async (_text: string) => 'Marketing');
const speak = vi.fn(async (_text: string) => true);
const cancel = vi.fn();
function open() {
  return mount(PilotPanel, { props: { run, speak, cancel, shortcut: true } });
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.useFakeTimers();
  mic.words = 'List workspaces';
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('waits through idle time, clicks and mid-sentence pauses, then reopens after speech playback for another turn', async () => {
  let finish!: () => void;
  speak.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(true); }));
  const panel = open();
  expect(panel.find('textarea').exists()).toBe(false);
  expect(mic.start).toHaveBeenCalledOnce();
  await sound(0.01, 18000);
  await sound(0.6, 128);
  await sound(0, 2000);
  expect(mic.stop).not.toHaveBeenCalled();
  expect(mic.nativeStart).not.toHaveBeenCalled();
  expect(mic.append).not.toHaveBeenCalled();
  await sound(0.16, 550);
  expect(mic.nativeStart).toHaveBeenCalledExactlyOnceWith({ sessionId: 'pilot-mic', sampleRate: 16000 });
  expect(mic.append.mock.calls.every(([id]) => id === 'pilot-mic')).toBe(true);
  const samples = mic.append.mock.calls.flatMap(([, chunk]) => [...new Float32Array(chunk)]);
  expect(samples.length).toBeLessThan(16000);
  expect(samples.filter(value => value > 0)).toHaveLength(550 * 16);
  await sound(0.015, 740);
  await sound(0.25, 350);
  expect(run).not.toHaveBeenCalled();
  await sound(0.01, 1400);
  expect(run).toHaveBeenCalledWith('List workspaces');
  expect(speak).toHaveBeenCalledWith('Marketing');
  await advance(8000);
  expect(mic.start).toHaveBeenCalledOnce();
  finish();
  await advance(600);
  expect(mic.start).toHaveBeenCalledTimes(2);
  mic.words = 'Open it';
  await sound(0.24, 300);
  await sound(0, 1600);
  expect(run.mock.calls).toEqual([['List workspaces'], ['Open it']]);
  expect(mic.start).toHaveBeenCalledTimes(3);
  await panel.get('button').trigger('click');
  expect(panel.emitted('close')).toHaveLength(1);
  expect(mic.cancel).toHaveBeenCalledOnce();
  panel.unmount();
});

it('stops on Escape while a command is running and ignores late replies', async () => {
  let finish!: (value: string) => void;
  run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const panel = open();
  await sound(0.3, 400);
  await sound(0, 1500);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(cancel).toHaveBeenCalledOnce();
  finish('Late reply');
  await advance(3000);
  expect(speak).not.toHaveBeenCalled();
  expect(mic.start).toHaveBeenCalledOnce();
  panel.unmount();
});

it('does not dispatch an empty transcript or a spoken stop request', async () => {
  const panel = open();
  for (mic.words of ['', 'Stop listening.']) {
    await sound(0.3, 400);
    await sound(0, 1700);
  }
  expect(run).not.toHaveBeenCalled();
  expect(panel.emitted('close')).toHaveLength(1);
  panel.unmount();
});

it('shows a denied microphone without looping on permission requests', async () => {
  const panel = open();
  mic.error!.value = 'Microphone access denied';
  await flushPromises();
  expect(panel.text()).toContain('Microphone access denied');
  await advance(3000);
  expect(mic.start).toHaveBeenCalledOnce();
  panel.unmount();
});

it('shows a short result when speech is muted and clears it on the next command', async () => {
  speak.mockResolvedValueOnce(false);
  const panel = open();
  vi.spyOn(panel.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 128));
  await sound(0.2, 500);
  await sound(0, 1600);
  expect(panel.get('output').text()).toBe('Marketing');
  await sound(0.24, 350);
  expect(panel.find('output').exists()).toBe(false);
  expect(panel.emitted('expand')).toEqual([[128], [0]]);
  panel.unmount();
});

it('accepts a command over steady background noise, then returns to listening', async () => {
  const panel = open();
  await sound(0.08, 6000);
  expect(mic.nativeStart).not.toHaveBeenCalled();
  await sound(0.42, 700);
  await sound(0.08, 1800);
  expect(run).toHaveBeenCalledOnce();
  expect(mic.start).toHaveBeenCalledTimes(2);
  panel.unmount();
});

it('discards prolonged noise, waits for quiet and accepts the next command', async () => {
  const panel = open();
  await sound(0.15, 65000);
  expect(mic.nativeCancel).toHaveBeenCalledExactlyOnceWith('pilot-mic');
  expect(mic.nativeStart).toHaveBeenCalledOnce();
  expect(mic.append.mock.calls.reduce((n, [, chunk]) => n + chunk.byteLength, 0)).toBeLessThanOrEqual(30 * 16000 * 4);
  await sound(0, 1600);
  expect(run).not.toHaveBeenCalled();
  await sound(0.3, 500);
  await sound(0, 1500);
  expect(run).toHaveBeenCalledExactlyOnceWith('List workspaces');
  panel.unmount();
});

it('keeps long replies readable while hovered, then dismisses without another click', async () => {
  const reply = 'Marketing · review in progress.\n'.repeat(18).trim();
  run.mockResolvedValueOnce(reply);
  speak.mockResolvedValueOnce(false);
  const panel = open();
  await sound(0.3, 500);
  await sound(0, 1600);
  await advance(8000);
  expect(panel.get('output').text()).toBe(reply);
  await panel.get('output').trigger('mouseenter');
  await advance(40000);
  expect(panel.get('output').text()).toBe(reply);
  await panel.get('output').trigger('mouseleave');
  await advance(8000);
  expect(panel.find('output').exists()).toBe(false);
  panel.unmount();
});

function realtimePanel(command: () => Promise<string | null>) {
  const realtime = vi.fn(async (_input: import('@workspace/core/pilot').PilotRealtimeInput) => {});
  let event!: (input: import('@workspace/core/pilot').PilotRealtimeEvent) => void;
  const panel = mount(PilotPanel, { props: { run: command, speak, cancel, shortcut: true, realtime,
    subscribe: listener => { event = listener; return () => {}; } } });
  return { realtime, panel, event };
}

it('keeps one mic open through the reply and follow-up, stops queued audio on interruption and closes on voice stop', async () => {
  const command = vi.fn(async (): Promise<string | null> => 'Marketing').mockResolvedValueOnce('Marketing').mockResolvedValueOnce(null);
  const stop = vi.fn();
  vi.stubGlobal('AudioContext', class {
    currentTime = 1;
    resume = async () => {};
    close = async () => {};
    createBuffer() { return { getChannelData: () => new Float32Array(24000), duration: 1 }; }
    createBufferSource() { return { connect: vi.fn(), start: vi.fn(), stop, disconnect: vi.fn() }; }
  });
  const { realtime, panel, event } = realtimePanel(command);
  await sound(0.2, 512);
  expect(realtime).toHaveBeenCalledWith({ type: 'audio', audio: expect.any(ArrayBuffer), sampleRate: 16000 });
  expect(mic.nativeStart).not.toHaveBeenCalled();
  event({ type: 'speech', turn: 1 });
  await flushPromises();
  expect(realtime).toHaveBeenCalledWith({ type: 'result', turn: 1, text: 'Marketing' });
  event({ type: 'audio', item: 'reply', pcm: new ArrayBuffer(48000) });
  await sound(0, 1400);
  expect(panel.attributes('data-phase')).toBe('speaking');
  expect(mic.stop).not.toHaveBeenCalled();
  expect(speak).not.toHaveBeenCalled();
  event({ type: 'done' });
  event({ type: 'muted' });
  await flushPromises();
  expect(stop).toHaveBeenCalledOnce();
  expect(panel.attributes('data-phase')).toBe('listening');
  event({ type: 'audio', item: 'reply', pcm: new ArrayBuffer(48000) });
  event({ type: 'speech', turn: 2 });
  await flushPromises();
  expect(stop).toHaveBeenCalledTimes(2);
  expect(realtime).toHaveBeenCalledWith({ type: 'truncate', item: 'reply', ms: 0 });
  expect(command).toHaveBeenCalledTimes(2);
  expect(mic.start).toHaveBeenCalledOnce();
  expect(panel.emitted('close')).toHaveLength(1);
  expect(realtime).toHaveBeenLastCalledWith({ type: 'close' });
  panel.unmount();
});

it('reuses the connection for follow-ups and preserves a completed action when feedback fails', async () => {
  const { realtime, panel, event } = realtimePanel(() => run('test'));
  await flushPromises();
  event({ type: 'speech', turn: 1 });
  await flushPromises();
  expect(realtime).toHaveBeenCalledWith({ type: 'result', turn: 1, text: 'Marketing' });
  realtime.mockImplementation(async input => { if (input.type === 'result') throw new Error('private error'); });
  event({ type: 'speech', turn: 2 });
  await flushPromises();
  expect(realtime.mock.calls.filter(([input]) => input.type === 'start')).toHaveLength(1);
  expect(run).toHaveBeenCalledTimes(2);
  expect(panel.text()).toContain('Marketing');
  expect(panel.text()).toContain('disconnected');
  expect(realtime).toHaveBeenLastCalledWith({ type: 'close' });
  panel.unmount();
});

it('closes capture on spoken stop while an earlier action is still waiting', async () => {
  let release!: (value: string) => void;
  const command = vi.fn(async (): Promise<string | null> => null)
    .mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve; }));
  const { event, panel, realtime } = realtimePanel(command);
  await flushPromises();
  event({ type: 'speech', turn: 1 });
  await flushPromises();
  event({ type: 'speech', turn: 2 });
  await flushPromises();
  expect(realtime).toHaveBeenLastCalledWith({ type: 'close' });
  expect(cancel).toHaveBeenCalledOnce();
  expect(mic.cancel).toHaveBeenCalledOnce();
  release('Late result');
  await flushPromises();
  expect(realtime.mock.calls.some(([item]) => item.type === 'result')).toBe(false);
  panel.unmount();
});
