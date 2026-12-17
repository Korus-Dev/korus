import { expect, it } from 'vitest';
import { realtimeResponse, response } from '../pilot-schema';
import { createUtterance } from '../pilot-utterance';

// Deliver captured audio back-to-back, as after a stalled renderer.
const pcm = (ms: number, amplitude = 0) => new Float32Array(ms * 48).fill(amplitude).buffer;

it('ignores a short noise and retains the first syllable without sending the whole idle recording', () => {
  const speech = createUtterance({ sampleRate: 48_000 });
  speech.sample(pcm(100, 0.2));
  speech.sample(pcm(400));
  const pause = pcm(400);
  const first = pcm(100, 0.2);
  const second = pcm(100, 0.3);
  speech.sample(pause);
  speech.sample(first);
  expect(speech.active).toBe(false);
  speech.sample(second);
  expect(speech.active).toBe(true);
  expect(speech.leadIn).toHaveLength(3);
  expect(speech.leadIn[0]).toBe(pause);
  expect(speech.leadIn[1]).toBe(first);
  expect(speech.leadIn[2]).toBe(second);
});

it('ends a live command only after uninterrupted silence following the last word', () => {
  const speech = createUtterance({ sampleRate: 48_000 }, undefined, 600);
  speech.sample(pcm(200, 0.2));
  speech.sample(pcm(400));
  speech.sample(pcm(200, 0.2));
  speech.sample(pcm(400));
  expect(speech.ended).toBe(false);
  speech.sample(pcm(200));
  expect(speech.ended).toBe(true);
});

it('allows abbreviated live calls but requires a tool and bounds both kinds of action batch', () => {
  const short = { tool: 'openAgent', agent: '  agent-1  ' };
  expect(realtimeResponse.parse({ calls: [short] }).calls[0]?.agent).toBe('agent-1');
  expect(realtimeResponse.safeParse({ calls: [{ agent: 'agent-1' }] }).success).toBe(false);
  expect(response.safeParse({ calls: [short] }).success).toBe(false);

  const call = { ...short, workspace: '', color: '', repository: '', mission: '', text: '', engine: '', model: '' };
  for (const schema of [response, realtimeResponse]) {
    expect(schema.safeParse({ calls: Array(10).fill(call) }).success).toBe(true);
    expect(schema.safeParse({ calls: Array(11).fill(call) }).success).toBe(false);
  }
});
