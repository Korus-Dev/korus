import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

// Renders the real settings component and controls; native installation is replaced
// only at the desktop IPC boundary. Never changes the machine's authorization policy.
const repo = fileURLToPath(new URL('../', import.meta.url));
const root = await mkdtemp(path.join(os.tmpdir(), 'locked-use-ui-'));
const output = path.resolve(process.argv[2] ?? '/tmp/korus-locked-use-ui');
await mkdir(output, { recursive: true });
await writeFile(path.join(root, 'index.html'), '<html><body><div id="app"></div><script type="module" src="/entry.js"></script></body></html>');
await writeFile(path.join(root, 'entry.js'), `
import {createApp, h, ref} from 'vue';
import ElementPlus from 'element-plus';
import '${repo}node_modules/element-plus/dist/index.css';
import '${repo}client/vue/src/styles/variables.css';
import {i18n} from '${repo}client/vue/src/i18n/index.ts';
import {configureAppClient} from '${repo}client/vue/src/platform-api.ts';
import Settings from '${repo}client/vue/src/components/LockedComputerUseSettings.vue';
document.body.style.cssText='margin:32px;font-family:system-ui;background:var(--color-bg);color:var(--color-text)';
let status={supported:true,installed:false,enabled:false,accessibilityTrusted:true,screenLocked:false};
let fail=true;window.calls=[];
configureAppClient({platform:'desktop',api:{lockedComputerUse:async action=>{
 window.calls.push(action);
 if(action==='enable'&&fail){fail=false;throw new Error('Administrator approval was cancelled.');}
 if(action==='enable')status={...status,installed:true,enabled:true};
 if(action==='disable')status={...status,enabled:false};
 if(action==='remove')status={...status,installed:false,enabled:false};
 return status;
}}});
createApp({setup(){const keep=ref(false);return()=>h(Settings,{keepUnlocked:keep.value,saveKeepUnlocked:async value=>{keep.value=value;window.calls.push(value?'prevent':'off');}})}}).use(ElementPlus).use(i18n).mount('#app');
`);
const server = await createServer({ root, configFile: false, plugins: [vue()], logLevel: 'error',
  resolve: { alias: { vue: path.join(repo, 'node_modules/vue/dist/vue.runtime.esm-bundler.js'),
    'element-plus': path.join(repo, 'node_modules/element-plus'), '@workspace/core': path.join(repo, 'core/src') }, dedupe: ['vue'] },
  server: { host: '127.0.0.1', port: 0, fs: { allow: [root, repo] } } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 900, height: 320 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`);
  async function choose(label) {
    await page.locator('.el-select').click();
    await page.getByRole('option', { name: label, exact: true }).click();
  }
  await page.waitForFunction(() => window.calls.includes('status'));
  await choose('Prevent automatic locking');
  await page.getByText(/even when idle/).waitFor();
  await choose('Allow use while locked');
  await page.getByText('Administrator approval was cancelled.').waitFor({ state: 'visible' });
  assert.match(await page.locator('.el-select__placeholder').innerText(), /Prevent automatic locking/);
  await choose('Allow use while locked');
  await page.getByRole('button', { name: 'Remove locked Computer Use component' }).waitFor();
  await page.screenshot({ path: path.join(output, 'enabled.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Remove locked Computer Use component' }).click();
  await page.waitForFunction(() => document.querySelector('.el-select__placeholder')?.textContent === 'Off');
  assert.deepEqual(await page.evaluate(() => window.calls), ['status', 'prevent', 'enable', 'enable', 'off', 'remove']);
  assert.deepEqual(errors, []);
  await writeFile(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['prevent automatic locking', 'cancelled installation preserves prevent mode', 'retry enables', 'removal disables'], errors }, null, 2));
  console.log(output);
} finally {
  await browser?.close(); await server.close(); await rm(root, { recursive: true, force: true });
}
