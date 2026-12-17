export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

export function pcm(audio: ArrayBuffer, rate: number, target: number) {
  const samples = new Float32Array(audio);
  const result = Buffer.alloc(Math.round(samples.length * target / rate) * 2);
  for (let i = 0; i < result.length / 2; i++) {
    const at = i * rate / target;
    const index = Math.floor(at);
    const a = samples[index]!;
    const b = samples[index + 1] ?? a;
    result.writeInt16LE(Math.round(32767 * Math.max(-1, Math.min(1, a + (b - a) * (at - index)))), i * 2);
  }
  return result;
}
