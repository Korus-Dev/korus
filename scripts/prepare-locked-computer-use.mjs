import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import product from '../core/src/product.json' with { type: 'json' };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const xml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const plist = entries => `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${Object.entries(entries).map(([key, value]) => `<key>${xml(key)}</key>${typeof value === 'boolean' ? `<${value}/>` : `<string>${xml(value)}</string>`}`).join('')}</dict></plist>`;

export async function stageLockedUseBundle({ destination, binary, plugin, hostID, name, version }) {
  if (!/^[A-Za-z0-9.-]{3,60}$/.test(hostID)) throw new Error('Invalid Locked Computer Use host identifier.');
  const app = path.join(destination, 'Locked Computer Use.app');
  const contents = path.join(app, 'Contents');
  const pluginContents = path.join(contents, 'PlugIns', `${hostID}.LockedUseAuthorization.bundle`, 'Contents');
  await fs.mkdir(path.join(contents, 'MacOS'), { recursive: true });
  await fs.mkdir(path.join(pluginContents, 'MacOS'), { recursive: true });
  await fs.copyFile(binary, path.join(contents, 'MacOS/locked-use-service'));
  await fs.copyFile(plugin, path.join(pluginContents, 'MacOS/LockedUseAuthorization'));
  await fs.chmod(path.join(contents, 'MacOS/locked-use-service'), 0o755);
  await fs.chmod(path.join(pluginContents, 'MacOS/LockedUseAuthorization'), 0o755);
  const shared = { CFBundleVersion: version, CFBundleShortVersionString: version, LockedUseHostID: hostID, LSMinimumSystemVersion: '14.0' };
  await fs.writeFile(path.join(contents, 'Info.plist'), plist({ ...shared,
    CFBundleIdentifier: `${hostID}.locked-use`, CFBundleExecutable: 'locked-use-service', CFBundlePackageType: 'APPL',
    CFBundleName: `${name} Locked Computer Use`, CFBundleDisplayName: `${name} Locked Computer Use`, LockedUseProductName: name, LSUIElement: true }));
  await fs.writeFile(path.join(pluginContents, 'Info.plist'), plist({ ...shared,
    CFBundleIdentifier: `${hostID}.locked-use.authorization`, CFBundleExecutable: 'LockedUseAuthorization', CFBundlePackageType: 'BNDL' }));
  return app;
}

async function prepare() {
  if (process.platform !== 'darwin') return;
  const packagePath = path.join(root, 'native/locked-computer-use');
  const configuration = process.argv.includes('--debug') ? 'debug' : 'release';
  execFileSync('swift', ['build', '--package-path', packagePath, '-c', configuration, '--jobs', '2'], { stdio: 'inherit' });
  const binaryPath = execFileSync('swift', ['build', '--package-path', packagePath, '-c', configuration, '--show-bin-path'], { encoding: 'utf8' }).trim().split('\n').at(-1);
  const metadata = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const app = await stageLockedUseBundle({ destination: path.join(root, 'client/electron/.locked-computer-use'),
    binary: path.join(binaryPath, 'locked-use-service'), plugin: path.join(binaryPath, 'libLockedUseAuthorization.dylib'),
    hostID: product.appId, name: product.name, version: metadata.version });
  // Development bundles are intentionally untrusted for unlocking. Forge applies
  // Developer ID signatures to nested code during normal release packaging.
  execFileSync('codesign', ['--force', '--sign', '-', path.join(app, 'Contents/PlugIns', `${product.appId}.LockedUseAuthorization.bundle`)]);
  execFileSync('codesign', ['--force', '--sign', '-', app]);
  console.log(`Prepared ${app}`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await prepare();
