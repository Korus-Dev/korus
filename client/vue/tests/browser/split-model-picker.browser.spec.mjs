import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import { test } from 'vitest';
import { sdkSourcePlugin } from '../../../../vite.sdk-aliases.ts';

test('the trailing model picker owns pointer input across the split divider', async () => {
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'split-model-picker-'));
  const entry = `
import {createApp,h,ref} from 'vue';
import {HarnessModelSelector} from '@korus-dev/agent-ui-sdk';
import '@korus-dev/agent-ui-sdk/styles.css';
import Grid from '/src/components/AgentSplitGrid.vue';
import {i18n} from '/src/i18n/index.ts';
const ratios=ref({columns:0.6,rows:0.5}), panes=[{id:1,agentId:'left'},{id:2,agentId:'right'}];
const selection=ref({model:'one',reasoningEffort:'low'});
const models=[{id:'one',model:'one',displayName:'One',supportedReasoningEfforts:[{reasoningEffort:'high',description:''}]}];
createApp({render:()=>h(Grid,{layout:'2-vertical',panes,focusedPaneId:2,ratios:ratios.value,onResize:value=>ratios.value=value},{
  default:({agentId})=>h('div',{class:'conversation-pane',style:'height:450px;padding:16px'},agentId==='right'?
    h(HarnessModelSelector,{style:'width:170px',models,selection:selection.value,'onUpdate:selection':value=>selection.value=value}):'Outside'),
})}).use(i18n).mount('#app');
`;
  const server = await createServer({
    root: path.resolve(import.meta.dirname, '../..'), configFile: false, logLevel: 'error', cacheDir,
    server: { host: '127.0.0.1', port: 0 },
    optimizeDeps: { noDiscovery: true, include: ['vue', 'vue-i18n', 'element-plus', '@tabler/icons-vue', 'beautiful-mermaid', 'elkjs/lib/elk.bundled.js', 'parse-git-diff', '@korus-dev/agent-ui-sdk'] },
    plugins: [sdkSourcePlugin, vue(), {
      name: 'split-model-picker-fixture',
      configureServer(server) {
        server.middlewares.use('/split-picker', (_, res) => {
          res.setHeader('Content-Type', 'text/html');
          res.end('<!doctype html><body class="agent-ui-theme" style="margin:0"><div id="app"></div><script type="module" src="/picker-fixture.js"></script></body>');
        });
      },
      resolveId(id) { if (id === '/picker-fixture.js') return '\0split-picker'; },
      load(id) { if (id === '\0split-picker') return entry; },
    }],
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
    page.setDefaultTimeout(2_500);
    await page.goto(new URL('/split-picker', server.resolvedUrls.local[0]).href);
    const trigger = page.locator('button.provider-model-selector');
    const divider = page.getByRole('separator');
    try { await trigger.waitFor({ timeout: 10_000 }); }
    catch (error) { throw new Error(`${error.message}\n${errors.join('\n')}\n${await page.locator('body').innerHTML()}`); }
    await divider.evaluate(el => el.addEventListener('pointerdown', () => el.dataset.hit = 'true'));
    const bounds = await divider.boundingBox();
    const x = bounds.x + bounds.width / 2;
    await trigger.click();
    const row = page.getByRole('menuitem', { name: /One/ });
    const choice = page.getByRole('menuitemradio', { name: 'high' });
    await row.hover();
    await page.waitForFunction(({ x }) => {
      const item = document.querySelector('[role="menuitemradio"]');
      const box = item?.getBoundingClientRect();
      return box?.width && box.left < x && x < box.right;
    }, { x });
    const box = await choice.boundingBox();
    const y = box.y + box.height / 2;
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent.trim(), { x, y }), 'high');
    await page.mouse.move(x, y, { steps: 8 });
    await page.mouse.click(x, y);
    assert.match(await trigger.textContent(), /high/);
    assert.equal(await divider.getAttribute('data-hit'), null);

    await trigger.click();
    await row.focus();
    await page.keyboard.press('Escape');
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    assert.ok(await trigger.evaluate(el => document.activeElement === el));
    await page.keyboard.press('Enter');
    await row.focus();
    await page.keyboard.press('Tab');
    assert.ok(await choice.evaluate(el => document.activeElement === el));
    await page.keyboard.press('Enter');
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    await trigger.click();
    await page.getByText('Outside', { exact: true }).click();
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(await divider.evaluate(el => getComputedStyle(el).cursor), 'col-resize');
    await page.mouse.move(x, 250);
    await page.mouse.down();
    await page.mouse.move(x - 40, 250);
    await page.mouse.up();
    assert.equal(await divider.getAttribute('aria-valuenow'), '56');
  } finally {
    await browser?.close();
    await server.close();
    await rm(cacheDir, { recursive: true, force: true });
  }
});
