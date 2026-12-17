import { chmodSync, copyFileSync } from 'node:fs';
import { skydiveBuildEnabled } from '../core/src/app-plugins.ts';

if (skydiveBuildEnabled && process.platform === 'darwin') {
  const cli = new URL(import.meta.resolve('skydive-mac-cli/bin/skydive-mac-cli'));
  const output = new URL('../client/electron/assets/skydive-mac-cli', import.meta.url);
  copyFileSync(cli, output);
  chmodSync(output, 0o755);
}
