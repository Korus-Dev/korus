import { pcm } from './speech-stream';

const endpoint = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export function geminiSocket(key: string) {
  const socket = new WebSocket(endpoint + '?key=' + encodeURIComponent(key));
  socket.binaryType = 'arraybuffer';
  return socket;
}

export function geminiAudio(chunk: ArrayBuffer, sampleRate: number) {
  return { realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: pcm(chunk, sampleRate, 16000).toString('base64') } } };
}
