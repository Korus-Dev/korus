import { flushPromises, mount } from '@vue/test-utils';
import { expect, it, vi } from 'vitest';
import PilotPanel from '../PilotPanel.vue';

const speech = vi.hoisted(() => ({ finish: (text: string) => { void text; }, cancel: vi.fn() }));
vi.mock('@korus-dev/agent-ui-sdk', async original => {
  const { ref } = await import('vue');
  return {
    ...await original<typeof import('@korus-dev/agent-ui-sdk')>(),
    useComposerVoice: ({ onTranscript }: { onTranscript(text: string): void }) => {
      const isRecording = ref(false);
      speech.finish = onTranscript;
      return {
        isRecording, isStarting: ref(false), isTranscribing: ref(false), transcript: ref({ partialText: 'Listening now' }),
        buttonDisabled: ref(false), error: ref(null), dispose: vi.fn(),
        toggle: () => { isRecording.value = true; },
        stop: () => { isRecording.value = false; onTranscript('Open Settings'); },
        cancel: () => { isRecording.value = false; speech.cancel(); },
      };
    },
  };
});

it('submits on release, discards cancelled speech and allows a typed follow-up', async () => {
  const run = vi.fn(async () => 'Opened.');
  const panel = mount(PilotPanel, { props: { run, cancel: vi.fn(), shortcut: true } });
  const mic = panel.get('[aria-label="Hold to talk"]');
  await mic.trigger('keydown', { key: ' ' });
  expect(panel.text()).toContain('Listening now');
  await mic.trigger('keyup', { key: ' ' });
  await flushPromises();
  expect(run).toHaveBeenCalledWith('Open Settings', true);
  expect(panel.text()).toContain('Opened.');
  await mic.trigger('keydown', { key: ' ' });
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  speech.finish('Ignore me');
  await flushPromises();
  expect(speech.cancel).toHaveBeenCalledOnce();
  await panel.get('textarea').setValue('List workspaces');
  await panel.get('textarea').trigger('keydown', { key: 'Enter' });
  expect(run.mock.calls).toEqual([['Open Settings', true], ['List workspaces', false]]);
  panel.unmount();
});

it('cancels from Escape when the text field is disabled during a request', async () => {
  const cancel = vi.fn();
  let finish!: (value: string) => void;
  const panel = mount(PilotPanel, { props: {
    run: () => new Promise<string>(resolve => { finish = resolve; }), cancel, shortcut: false,
  } });
  await panel.get('textarea').setValue('Open settings');
  await panel.get('textarea').trigger('keydown', { key: 'Enter' });
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(cancel).toHaveBeenCalledOnce();
  finish('Cancelled.');
  await flushPromises();
  expect(panel.get('textarea').element.disabled).toBe(false);
  panel.unmount();
});
