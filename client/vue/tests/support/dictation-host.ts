import { vi } from 'vitest';
import type { HostCapabilities, StreamingTranscription } from '@korus-dev/agent-ui-sdk/host';

/** Synthetic external media and transcription; SDK controls and session logic stay real. */
export function installDictationHost() {
  const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const microphone = vi.fn(async () => ({ getTracks: () => [track] }));
  const streaming: StreamingTranscription = {
    start: vi.fn(async () => {}),
    append: vi.fn(async () => {}),
    stop: vi.fn(async () => ({ text: 'Support Windows.' })),
    cancel: vi.fn(async () => {}),
    onEvent: vi.fn(() => () => {}),
  };
  const host: HostCapabilities = {
    capabilities: { attachments: false, clipboard: false, externalLinks: false, transcription: true },
    copyToClipboard: vi.fn(async () => {}),
    ingestAttachments: vi.fn(async () => []),
    openExternal: vi.fn(async () => {}),
    pickAttachments: vi.fn(async () => []),
    transcribeAudio: vi.fn(async () => ({ text: '' })),
    streamingTranscription: streaming,
  };
  vi.stubGlobal('agentUiHostCapabilities', host);
  vi.stubGlobal('navigator', { language: 'en-US', userAgent: navigator.userAgent, mediaDevices: { getUserMedia: microphone } });
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16000;
    destination = {};
    audioWorklet = { addModule: vi.fn(async () => {}) };
    createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() }; }
    async resume() {}
    async close() {}
  });
  vi.stubGlobal('AudioWorkletNode', class {
    port = {
      onmessage: undefined as undefined | ((event: { data: string }) => void),
      postMessage: (message: string) => { if (message === 'stop') this.port.onmessage?.({ data: 'stopped' }); },
      close: vi.fn(),
    };
    connect() {}
    disconnect() {}
  });
  return { host, streaming, microphone, track };
}
