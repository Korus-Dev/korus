import { sdkSourcePlugin } from '../../../../vite.sdk-aliases.ts';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';

// The real picker in Chromium: focus styles rely on :focus-within and :has(), which jsdom does not apply.
test('the saved drafts separator keeps the border color while the search field has focus', async () => {
  const repository = fileURLToPath(new URL('../../../../', import.meta.url));
  const server = await createServer({ configFile: false, root: `${repository}/client/vue/tests/browser/fixtures/saved-prompt-drafts`,
    resolve: { alias: { '@workspace/core': `${repository}/core/src` }, dedupe: ['vue'] }, plugins: [sdkSourcePlugin, vue()],
    server: { host: '127.0.0.1', port: 0, fs: { allow: [repository] } }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 600, height: 400 } });
    await page.goto(server.resolvedUrls.local[0]);
    const search = page.getByRole('searchbox');
    await search.focus();
    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'searchbox');
    const [separator, frame] = await page.evaluate(() => [
      getComputedStyle(document.querySelector('.saved-prompt-draft-picker__header')).borderBottomColor,
      getComputedStyle(document.querySelector('.saved-prompt-draft-picker')).borderTopColor,
    ]);
    assert.equal(separator, frame, 'the separator stays the picker border color, not the focus accent');
  } finally { await browser?.close(); await server.close(); }
}, 60_000);
