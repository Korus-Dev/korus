import { describe, expect, it } from 'vitest';
import { runSkydive } from '../skydive-tools';

// Exercise the child process boundary without launching or typing into a desktop app.
const task = { app_bundle_id: 'com.apple.calculator', task: 'Multiply 37 by 17', expected_text: '629' };
function helper(responses: string[]) {
  return [process.execPath, '-e', `
    const states = ${JSON.stringify(responses)};
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      if (line.startsWith('{')) {
        const input = JSON.parse(line);
        if (input.app !== 'com.apple.calculator' || !input.text.includes('Multiply 37 by 17') || input.expected !== '629') process.exit(1);
        console.log(states.shift());
      } else if (line === 'status') console.log(states.shift() ?? 'working');
      else if (line === 'stop') console.log('stop_requested');
      else process.exit(1);
    });
  `] as const;
}

describe('Skydive task', () => {
  it('waits through initial idle and transient idle, and verifies only newly observed text', async () => {
    const mac = helper(['submitted', 'idle', 'working', 'idle', 'working', 'verified', 'verified', 'verified']);
    await expect(runSkydive(task, new AbortController().signal, mac)).resolves.toMatchObject({
      state: 'verified', submitted: true, verified: true,
    });
  });

  it('preserves a refused submission and stops on cancellation without retrying', async () => {
    await expect(runSkydive(task, new AbortController().signal, helper(['existing_draft']))).rejects.toThrow('existing_draft');
    await expect(runSkydive(task, new AbortController().signal, ['/missing-skydive-helper'])).rejects.toThrow('submission_unknown');
    const controller = new AbortController();
    controller.abort();
    await expect(runSkydive(task, controller.signal, helper(['submitted']))).rejects.toThrow();
  });
});
