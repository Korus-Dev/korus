import { product } from '@workspace/core/product';
import { describe, expect, it } from 'vitest';
import { runSkydive } from '../skydive-tools';

// Exercise the real pipe and exit codes without touching the desktop.
const task = { app_bundle_id: 'com.apple.calculator', task: 'Multiply 37 by 17', timeout_seconds: 23 };
function cli(reply: unknown, code = 0) {
  return [process.execPath, '-e', `
    const args = process.argv.slice(1);
    if (args.join(' ') !== '--json --timeout 23 -') process.exit(1);
    const input = require('node:fs').readFileSync(0, 'utf8');
    if (!input.includes('com.apple.calculator') || input.split('Multiply 37 by 17').length !== 2) process.exit(1);
    if (!input.includes('Skydive Result')) process.exit(1);
    if (!input.includes('bring ${product.name} back to the foreground')) process.exit(1);
    console.error('private diagnostic');
    console.log(${JSON.stringify(typeof reply === 'string' ? reply : JSON.stringify(reply))});
    process.exitCode = ${code};
  `, '--'] as const;
}

describe('Skydive task', () => {
  it.each([
    ['busy', 75, /already in use.*nothing was sent.*finish/i],
    ['draft', 75, /draft.*nothing was sent/i],
    ['open_skydive', 69, /couldn.t start.*nothing was sent.*ChatGPT.*sidebar/i],
    ['skydive_closed', 69, /ChatGPT.*sidebar/i],
    ['accessibility', 77, /System Settings.*Accessibility/i],
    ['macos_version', 69, /macOS 26.*nothing was sent/i],
  ] as const)('explains how to recover from %s before submission', async (kind, code, message) => {
    const run = runSkydive(task, new AbortController().signal, cli({ ok: false, kind, submitted: false, error: 'private diagnostic' }, code));
    await expect(run).rejects.toThrow(message);
    await expect(run).rejects.not.toThrow('private diagnostic');
  });

  it('returns the answer without claiming an independent verification', async () => {
    const mac = cli({ ok: true, submitted: true, answer: '629', mode: 'title', version: '1.1.0' });
    await expect(runSkydive(task, new AbortController().signal, mac)).resolves.toEqual({
      state: 'answered', answer: '629', submitted: true, verified: false,
    });
  });

  it('keeps a blocked reply separate from a successful result', async () => {
    const blocked = cli({ ok: false, submitted: true, kind: 'blocked', error: 'Window closed' }, 4);
    await expect(runSkydive(task, new AbortController().signal, blocked)).resolves.toMatchObject({
      state: 'blocked', submitted: true, verified: false, reason: 'Window closed',
    });
  });

  it('never promises nothing was sent after submission, on an invalid reply or on a lost connection', async () => {
    for (const mac of [
      cli({ ok: false, submitted: true, kind: 'busy' }, 75),
      cli({ ok: false, submitted: true, kind: 'timeout' }, 2),
      cli({ ok: true, submitted: false, answer: '629' }),
      cli('submitted'), cli('malformed output'),
    ]) {
      await expect(runSkydive(task, new AbortController().signal, mac)).rejects.toThrow(/check Skydive.*before/i);
    }
  });

  it('reports a missing CLI and stops on cancellation without retrying', async () => {
    await expect(runSkydive(task, new AbortController().signal, ['/missing-skydive-helper'])).rejects.toThrow(/missing/i);
    const controller = new AbortController();
    controller.abort();
    await expect(runSkydive(task, controller.signal, cli({ ok: true, submitted: true, answer: '629' }))).rejects.toThrow();
  });
});
