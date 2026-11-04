import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { app, dialog } from 'electron';
import { product } from '@workspace/core/product';
import type { LockedComputerUseAction, LockedComputerUseStatus } from '@workspace/core/locked-computer-use';

const exec = promisify(execFile);
type NativeStatus = Omit<LockedComputerUseStatus, 'enabled'>;
export type LockedUseTurn = { id: string; active: () => boolean; cancel?: () => void };
type Options = {
  helperPath: string;
  statePath: string;
  probe?: () => Promise<NativeStatus>;
  administer?: (action: 'install' | 'remove') => Promise<void>;
  confirmEnable?: () => Promise<boolean>;
};

/** Owns desktop consent and the signed native service, never accepts a model-provided grant. */
export class LockedComputerUse {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<string, { resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private operationQueue: Promise<unknown> = Promise.resolve();
  private controlQueue: Promise<unknown> = Promise.resolve();
  private generation = 0;
  private interrupted = false;
  private activeTurn: LockedUseTurn | undefined;
  constructor(private readonly options: Options) {}

  control(action: LockedComputerUseAction): Promise<LockedComputerUseStatus> {
    const operation = this.controlQueue.then(() => this.change(action));
    this.controlQueue = operation.catch(() => undefined);
    return operation;
  }

  private async change(action: LockedComputerUseAction): Promise<LockedComputerUseStatus> {
    if (action === 'disable' || action === 'remove') {
      await this.persist(false);
      await this.stop();
      if (action === 'remove') await this.administer('remove');
    }
    if (action === 'permission') await exec(this.options.helperPath, ['request-permission'], { timeout: 10_000 });
    if (action === 'enable') {
      const status = await this.probe();
      if (!status.supported) throw new Error('Locked Computer Use requires a signed macOS build.');
      if (!status.accessibilityTrusted) throw new Error('Grant Accessibility permission to Locked Computer Use, then enable it again.');
      if (!await (this.options.confirmEnable?.() ?? this.confirmEnable())) return this.status();
      if (!status.installed) await this.administer('install');
      if (!(await this.probe()).installed) throw new Error('Locked Computer Use installation could not be verified.');
      await this.persist(true);
    }
    return this.status();
  }

  private async enabled(): Promise<boolean> {
    try { return (JSON.parse(await fs.readFile(this.options.statePath, 'utf8')) as { enabled?: unknown }).enabled === true; }
    catch { return false; }
  }
  private async persist(enabled: boolean): Promise<void> {
    await fs.mkdir(path.dirname(this.options.statePath), { recursive: true });
    const temporary = `${this.options.statePath}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify({ enabled }), { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, this.options.statePath);
    } finally { await fs.rm(temporary, { force: true }); }
  }
  private async status(): Promise<LockedComputerUseStatus> {
    const native = await this.probe();
    return { ...native, enabled: native.installed && await this.enabled() };
  }
  private async probe(): Promise<NativeStatus> {
    if (this.options.probe) return this.options.probe();
    const { stdout } = await exec(this.options.helperPath, ['status'], { timeout: 5_000, maxBuffer: 64 * 1024 });
    const result = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (result.ok !== true || ['supported', 'installed', 'accessibilityTrusted', 'screenLocked'].some(key => typeof result[key] !== 'boolean')) {
      throw new Error('Locked Computer Use returned an invalid status.');
    }
    return { supported: result.supported === true, installed: result.installed === true,
      accessibilityTrusted: result.accessibilityTrusted === true, screenLocked: result.screenLocked === true };
  }

  withAccess<T>(turn: LockedUseTurn | undefined, run: () => Promise<T>): Promise<T> {
    const generation = this.generation;
    const operation = this.operationQueue.then(async () => {
      if (generation !== this.generation) throw new Error('Computer Use was stopped.');
      const status = await this.status();
      if (!status.screenLocked) return run();
      if (!status.enabled) throw new Error('Your Mac is locked. Enable locked Computer Use or unlock it manually.');
      if (!turn?.active()) throw new Error('Locked Computer Use requires an active turn on this host.');
      this.activeTurn = turn;
      this.interrupted = false;
      let cancellationSent = false;
      const watch = setInterval(() => {
        if (!cancellationSent && !turn.active()) {
          cancellationSent = true; this.interrupted = true; turn.cancel?.();
          void this.request('end').catch(() => this.stop().catch(() => undefined));
        }
      }, 100);
      try {
        await this.request('begin', turn.id);
        if (this.interrupted || !turn.active()) throw new Error('The active turn ended.');
        const result = await run();
        if (this.interrupted || !turn.active()) throw new Error('The active turn ended or locked Computer Use was interrupted.');
        return result;
      } finally {
        clearInterval(watch);
        this.activeTurn = undefined;
        if (this.child) await this.request('end');
      }
    });
    this.operationQueue = operation.catch(() => undefined);
    return operation;
  }

  async stop(): Promise<void> {
    this.generation += 1;
    this.interrupted = true;
    this.activeTurn?.cancel?.();
    const child = this.child;
    if (!child) return;
    try { await this.request('end'); }
    finally {
      child.stdin.end();
      if (this.child === child) this.child = null;
      // EOF asks the service to relock before exiting. Its guardian survives a broker crash.
    }
  }

  checkTurn(): void {
    if (this.activeTurn && !this.activeTurn.active()) {
      this.interrupted = true;
      this.activeTurn.cancel?.();
      void this.stop().catch(() => undefined);
    }
  }

  private request(command: 'begin' | 'end', turn?: string): Promise<void> {
    if (!this.child) {
      if (command === 'end') return Promise.resolve();
      const child = spawn(this.options.helperPath, ['serve'], { stdio: ['pipe', 'pipe', 'pipe'] });
      this.child = child;
      let buffer = '';
      child.stdout.setEncoding('utf8');
      child.stderr.resume();
      const fail = (error: Error) => {
        if (this.child !== child) return;
        if (this.child === child) this.child = null;
        this.interrupted = true;
        this.activeTurn?.cancel?.();
        for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
        this.pending.clear();
      };
      child.on('error', fail);
      child.stdin.on('error', fail);
      child.on('close', () => fail(new Error('Locked Computer Use service stopped.')));
      child.stdout.on('data', (chunk: string) => {
        if (this.child !== child) return;
        buffer += chunk;
        if (buffer.length > 64 * 1024) { fail(new Error('Invalid locked-use response.')); child.stdin.end(); return; }
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
          try {
            const response = JSON.parse(line) as { id?: string; ok?: boolean; error?: string; event?: string };
            if (response.event === 'interrupted') { this.interrupted = true; this.activeTurn?.cancel?.(); }
            const entry = response.id ? this.pending.get(response.id) : undefined;
            if (entry && response.id) {
              clearTimeout(entry.timer); this.pending.delete(response.id);
              if (response.ok === true) entry.resolve();
              else entry.reject(new Error(response.error ?? 'Locked Computer Use failed.'));
            }
          } catch { fail(new Error('Invalid locked-use response.')); child.stdin.end(); }
        }
      });
    }
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id); this.interrupted = true; this.activeTurn?.cancel?.();
        this.child?.stdin.end(); reject(new Error('Locked Computer Use timed out.'));
      }, 10_000);
      this.pending.set(id, { resolve, reject, timer });
      this.child!.stdin.write(`${JSON.stringify({ id, command, ...(turn ? { turn } : {}) })}\n`);
    });
  }

  private async administer(action: 'install' | 'remove'): Promise<void> {
    if (this.options.administer) return this.options.administer(action);
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const command = `${quote(this.options.helperPath)} ${quote(action)}`;
    await exec('/usr/bin/osascript', ['-e', `do shell script ${JSON.stringify(command)} with administrator privileges`], { timeout: 120_000 });
  }
  private async confirmEnable(): Promise<boolean> {
    const result = await dialog.showMessageBox({ type: 'question', title: 'Allow Computer Use while locked?',
      message: `${product.name} can continue working in your apps while your Mac is locked.`,
      detail: 'During use, the session is temporarily unlocked behind a protected screen. Local keyboard or mouse input locks it again. Installing this feature requires administrator permission.',
      buttons: ['Cancel', 'Enable'], defaultId: 1, cancelId: 0 });
    return result.response === 1;
  }
}

let runtime: LockedComputerUse | undefined;
export function stopLockedComputerUse(): Promise<void> { return runtime?.stop() ?? Promise.resolve(); }
export function checkLockedComputerUseTurn(): void { runtime?.checkTurn(); }
export function lockedComputerUse(): LockedComputerUse {
  return runtime ??= new LockedComputerUse({
    helperPath: path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), '.locked-computer-use'),
      'Locked Computer Use.app', 'Contents', 'MacOS', 'locked-use-service'),
    statePath: path.join(app.getPath('userData'), 'locked-computer-use.json'),
  });
}
