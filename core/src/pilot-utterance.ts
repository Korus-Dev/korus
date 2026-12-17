// Measure mono Float32 PCM in capture time. A stalled renderer must never
// turn a delayed microphone callback into a pause mid-command.
export function createUtterance<T extends { sampleRate: number }>(options: T, levelChanged?: (level: number) => void, silenceMs = 1100) {
  // Start conservatively until a few quiet samples establish the room level.
  let floor = 0.04;
  let voiced = 0;
  let quiet = 0;
  let buffered = 0;
  const leadIn: ArrayBuffer[] = [];
  return {
    options, leadIn, active: false, ended: false, expired: false,
    sample(audio: ArrayBuffer) {
      const samples = new Float32Array(audio);
      const duration = 1000 * samples.length / options.sampleRate;
      let energy = 0;
      for (const value of samples) energy += value * value;
      const level = Math.min(1, Math.sqrt(energy / samples.length) * 8);
      levelChanged?.(Math.max(0, level - floor));

      if (this.active) {
        buffered += duration;
        this.expired = buffered > 30_000;
        quiet = level < Math.max(0.035, floor * 1.8) ? quiet + duration : 0;
        this.ended = quiet >= silenceMs;
        return;
      }

      // Retain the first syllable without sending a long idle recording.
      leadIn.push(audio);
      buffered += duration;
      while (buffered > 600 && leadIn.length > 1) {
        buffered -= 1000 * leadIn.shift()!.byteLength / Float32Array.BYTES_PER_ELEMENT / options.sampleRate;
      }
      if (level < Math.max(0.055, floor * 3)) {
        voiced = Math.max(0, voiced - duration);
        floor += 0.25 * (Math.min(level, 0.08) - floor);
      } else {
        voiced += duration;
        this.active = voiced >= 180;
      }
    },
  };
}
