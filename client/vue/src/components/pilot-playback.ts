// Keep the clock in audio frames. A response may finish generating well before
// the speaker has played it, and an interruption must discard the unheard tail.
export class PilotPlayback {
  private context?: AudioContext;
  private queue = new Map<AudioBufferSourceNode, { start: number; end: number; offset: number; item: string }>();
  private item?: string;
  private duration = 0;
  private end = 0;

  constructor(private drained: () => void) {}

  get active() { return this.queue.size > 0; }

  play(item: string, pcm: ArrayBuffer) {
    const context = this.context ??= new AudioContext({ latencyHint: 'interactive' });
    if (context.state === 'suspended') void context.resume();
    const samples = new Int16Array(pcm);
    const buffer = context.createBuffer(1, samples.length, 24000);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i]! / 32768;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const start = Math.max(context.currentTime, this.end);
    if (this.item !== item) this.duration = 0;
    this.item = item;
    this.end = start + buffer.duration;
    this.queue.set(source, { start, end: this.end, item, offset: this.duration });
    this.duration += buffer.duration;
    source.onended = () => {
      source.disconnect();
      if (this.queue.delete(source) && !this.active) this.drained();
    };
    source.start(start);
  }

  interrupt() {
    const now = this.context?.currentTime ?? 0;
    let played: { item: string; ms: number } | undefined;
    for (const [source, part] of this.queue) {
      if (!played && now < part.end) {
        played = { item: part.item, ms: Math.floor(1000 * (part.offset + Math.max(0, now - part.start))) };
      }
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.queue.clear();
    this.item = undefined;
    this.end = 0;
    return played;
  }

  dispose() {
    this.interrupt();
    void this.context?.close();
    this.context = undefined;
  }
}
