// npm run test:desktop [-- --studio] runs in a disposable profile.
// Release jobs reuse Forge's preload and renderer with --packaged.
import { createRequire } from 'node:module';
import { sdkSources } from '../../../scripts/sdk-sources.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { build as buildVite } from 'vite';
import product from '../../../core/src/product.json' with { type: 'json' };

const executable = createRequire(import.meta.url)('electron');
const desktop = path.resolve(import.meta.dirname, '..');
const sources = sdkSources(path.resolve(desktop, '../..'));
const alias = Object.fromEntries(Object.entries(sources.paths)
  .filter(([name]) => name.startsWith('@korus-dev/agent-ui-sdk/electron'))
  .map(([name, [file]]) => [name, file]));
const root = await mkdtemp(path.join(tmpdir(), 'korus-desktop-'));
try {
  const packaged = process.argv.includes('--packaged');
  const resources = process.platform === 'darwin' ? `${product.name}.app/Contents/Resources` : 'resources';
  const assets = packaged
    ? path.join(desktop, 'out', `${product.name}-${process.platform}-${process.arch}`, resources, 'app.asar', '.vite')
    : root;
  const outfile = path.join(root, 'probe.cjs');
  const common = { alias, bundle: true, platform: 'node', format: 'cjs', external: ['electron'] };
  await build({
    ...common, entryPoints: [path.join(import.meta.dirname, 'desktop.guest.mjs')], outfile,
    loader: { '.md': 'text' },
    define: { MAIN_WINDOW_VITE_DEV_SERVER_URL: 'undefined', MAIN_WINDOW_VITE_NAME: '"main_window"' },
  });
  if (!packaged) {
    await build({ ...common, entryPoints: [path.join(desktop, 'src/preload.ts')], outfile: path.join(assets, 'build/preload.js') });
    await buildVite({
      configFile: path.join(desktop, 'vite.renderer.config.ts'), logLevel: 'error', base: './',
      build: { outDir: path.join(assets, 'renderer/main_window'), sourcemap: false },
    });
  }
  const env = { ...process.env, APP_HOME: root, SMOKE_ASSETS: assets };
  delete env.ELECTRON_RUN_AS_NODE;
  execFileSync(await realpath(executable), [`--user-data-dir=${root}/profile`, '--disable-background-networking', outfile,
    ...(process.argv.includes('--studio') ? ['--studio'] : [])], { env, stdio: 'inherit', timeout: 90_000 });
} finally {
  await rm(root, { recursive: true, force: true });
}
