import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LockedComputerUse } from '../locked-computer-use';

describe('locked Computer Use host boundary', () => {
  let directory: string;
  let helperPath: string;
  let installed: boolean;
  let locked: boolean;
  let service: LockedComputerUse;
  const administer = vi.fn();
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'locked-use-'));
    helperPath = path.join(directory, 'helper');
    installed = false; locked = true; administer.mockReset();
    fs.writeFileSync(helperPath, `#!/usr/bin/env node
const readline = require('node:readline');
readline.createInterface({input:process.stdin}).on('line', line => {
 const r = JSON.parse(line);
 require('node:fs').appendFileSync(${JSON.stringify(path.join(directory, 'calls'))}, r.command+'\\n');
 console.log(JSON.stringify({id:r.id,ok:true}));
});
`, { mode: 0o755 });
    administer.mockImplementation(async (action: string) => { installed = action === 'install'; });
    service = new LockedComputerUse({ helperPath, statePath: path.join(directory, 'state.json'),
      probe: async () => ({ supported: true, installed, accessibilityTrusted: true, screenLocked: locked }),
      administer, confirmEnable: async () => true });
  });
  afterEach(async () => { await service.stop(); fs.rmSync(directory, { recursive: true, force: true }); });

  it('enables only after verified installation and keeps disable separate from removal', async () => {
    expect((await service.control('enable')).enabled).toBe(true);
    expect(administer).toHaveBeenCalledWith('install');
    expect(JSON.parse(fs.readFileSync(path.join(directory, 'state.json'), 'utf8'))).toStrictEqual({ enabled: true });
    expect((await service.control('disable')).enabled).toBe(false);
    expect((await service.control('status')).installed).toBe(true);
    await service.control('remove');
    expect(administer).toHaveBeenLastCalledWith('remove');
    expect((await service.control('status')).installed).toBe(false);
  });

  it('does not persist consent when the administrator prompt fails', async () => {
    administer.mockRejectedValue(new Error('Cancelled'));
    await expect(service.control('enable')).rejects.toThrow('Cancelled');
    expect((await service.control('status')).enabled).toBe(false);
  });

  it('rejects locked actions without opt-in or a host-validated active turn', async () => {
    const action = vi.fn();
    await expect(service.withAccess(undefined, action)).rejects.toThrow(/locked/i);
    await service.control('enable');
    await expect(service.withAccess(undefined, action)).rejects.toThrow(/active turn/i);
    await expect(service.withAccess({ id: 'turn', active: () => false }, action)).rejects.toThrow(/active turn/i);
    expect(action).not.toHaveBeenCalled();
  });

  it('relocks even when a desktop operation fails', async () => {
    await service.control('enable');
    await expect(service.withAccess({ id: 'turn', active: () => true }, async () => { throw new Error('capture failed'); }))
      .rejects.toThrow('capture failed');
    expect(fs.readFileSync(path.join(directory, 'calls'), 'utf8')).toBe('begin\nend\n');
  });

  it('serializes overlapping desktop actions through relock', async () => {
    await service.control('enable');
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const first = service.withAccess({ id: 'first', active: () => true }, async () => {
      enter();
      await released;
      return 'first';
    });
    await entered;
    const action = vi.fn(async () => 'second');
    const second = service.withAccess({ id: 'second', active: () => true }, action);
    expect(action).not.toHaveBeenCalled();
    release();
    await expect(first).resolves.toBe('first');
    await expect(second).resolves.toBe('second');
    expect(fs.readFileSync(path.join(directory, 'calls'), 'utf8')).toBe('begin\nend\nbegin\nend\n');
  });

  it('rejects success after turn cancellation', async () => {
    await service.control('enable');
    let active = true;
    const result = service.withAccess({ id: 'turn', active: () => active }, async () => { active = false; return 'stale success'; });
    await expect(result).rejects.toThrow(/ended/i);
    expect(fs.readFileSync(path.join(directory, 'calls'), 'utf8')).toBe('begin\nend\n');
  });

  it('leaves ordinary unlocked desktop operations unchanged', async () => {
    locked = false;
    await expect(service.withAccess(undefined, async () => 42)).resolves.toBe(42);
    expect(administer).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(directory, 'calls'))).toBe(false);
  });
});
