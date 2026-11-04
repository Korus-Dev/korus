import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { stageLockedUseBundle } from './prepare-locked-computer-use.mjs';

test('stages the service and authorization plug-in with consumer-owned signing identities', { skip: process.platform !== 'darwin' }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'locked-use-package-'));
  try {
    const binary = path.join(root, 'service'), plugin = path.join(root, 'plugin');
    await fs.writeFile(binary, 'service artifact'); await fs.writeFile(plugin, 'plugin artifact');
    const app = await stageLockedUseBundle({ destination: path.join(root, 'output'), binary, plugin,
      hostID: 'com.example.desktop', name: 'Example & Co', version: '1.2.3' });
    const info = target => JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', target], { encoding: 'utf8' }));
    const appInfo = info(path.join(app, 'Contents/Info.plist'));
    assert.equal(appInfo.CFBundleIdentifier, 'com.example.desktop.locked-use');
    assert.equal(appInfo.LockedUseProductName, 'Example & Co');
    const pluginRoot = path.join(app, 'Contents/PlugIns/com.example.desktop.LockedUseAuthorization.bundle');
    assert.equal(info(path.join(pluginRoot, 'Contents/Info.plist')).CFBundleIdentifier, 'com.example.desktop.locked-use.authorization');
    assert.equal(await fs.readFile(path.join(pluginRoot, 'Contents/MacOS/LockedUseAuthorization'), 'utf8'), 'plugin artifact');
    assert.ok((await fs.stat(path.join(app, 'Contents/MacOS/locked-use-service'))).mode & 0o100);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
