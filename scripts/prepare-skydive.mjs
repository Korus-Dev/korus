import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { skydiveBuildEnabled } from '../core/src/app-plugins.ts';

if (skydiveBuildEnabled && process.platform === 'darwin') {
  const sources = ['main.swift', 'EditorFocus.swift'].map(file =>
    fileURLToPath(new URL(`../native/skydive-helper/${file}`, import.meta.url)));
  const output = fileURLToPath(new URL('../client/electron/assets/app-skydive-helper', import.meta.url));
  execFileSync('swiftc', ['-O', ...sources, '-o', output], { stdio: 'inherit' });
}
