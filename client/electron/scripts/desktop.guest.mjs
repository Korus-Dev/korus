import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, nativeImage, shell } from 'electron';
import { registerNativeIpc } from '@korus-dev/agent-ui-sdk/electron';
import { ipcChannels } from '@workspace/core/ipc';
import { readClipboardPngBuffer } from '../src/main/clipboard-image';
import { linkToPaste } from '../src/main/link-paste';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { browserGuestPartition } from '@workspace/core/browser-guest';
import { BrowserToolPermissions } from '../src/main/browser-tool-permissions';
import { BrowserPane } from '../src/main/browser-pane';
import { createMainWindowOptions, secureBrowserGuestAttachment } from '../src/main/main-window';
import { PRIMARY_BROWSER_ID } from '@workspace/core/contracts';
import { registerInAppBrowserTools } from '../../backend/src/mcp/browser-tools';

const studio = 'https://codex-modeling-studio.openai.chatgpt.site';
const fixture = `<!doctype html>
<form toolname="search" tooldescription="Look up a record" toolautosubmit><input name="term" required><button>Find</button></form>
<iframe srcdoc='<form toolname="nested" tooldescription="Child frame"><input name="q"></form>'></iframe>
<script>
window.calls = 0;
document.querySelector('form').onsubmit = event => {
  event.preventDefault();
  event.respondWith(Promise.resolve({ term: new FormData(event.target).get('term'), agent: event.agentInvoked }));
};
window.register = () => document.modelContext.registerTool({
  name: 'change', description: 'Change a counter', annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { by: { type: 'integer' } }, required: ['by'] },
  execute({ by }) { window.calls += by; return { count: window.calls }; },
}, { signal: (window.controller = new AbortController()).signal });
register();
</script>`;

async function desktopWindow() {
  // A temporary Electron profile still shares the user's system clipboard.
  // Keep real ClipboardItems in memory except on disposable hosted runners.
  const system = process.env.GITHUB_ACTIONS === 'true' && process.env.SMOKE_RUNNER === 'github-hosted';
  if (!system) {
    let stored = [];
    Object.defineProperties(clipboard, {
      write: { value: async items => { stored = items; } },
      read: { value: async () => stored },
    });
  }
  const assets = process.env.SMOKE_ASSETS;
  const options = createMainWindowOptions(true);
  options.webPreferences.preload = path.join(assets, 'build/preload.js');
  const window = new BrowserWindow(options);
  const contents = window.webContents;
  contents.on('preload-error', (_event, _file, error) => { throw error; });
  registerNativeIpc({ ipcMain, clipboard, dialog, shell }, {
    isTrustedSender: event => event.sender === contents && event.senderFrame === contents.mainFrame,
  });
  // Mount a real Korus surface without starting a backend or authenticating providers.
  const { promise, resolve } = Promise.withResolvers();
  ipcMain.handleOnce(ipcChannels.browserResolveAnnotation, (_event, token, comment) => resolve([token, comment]));
  await window.loadFile(path.join(assets, 'renderer/main_window/index.html'), {
    query: { surface: 'annotation-overlay', token: 'smoke' },
  });
  assert.equal(await contents.executeJavaScript('typeof require'), 'undefined');
  await contents.executeJavaScript(`
    window.agentUiHostCapabilities.copyToClipboard({ text: 'Desktop', html: '<b>Desktop</b>' })
  `);
  const [rich] = await clipboard.read();
  assert.equal(await (await rich.getType('text/plain')).text(), 'Desktop');
  assert.match(await (await rich.getType('text/html')).text(), /<b>Desktop<\/b>/);
  const paste = { type: 'keyDown', meta: process.platform === 'darwin', control: process.platform !== 'darwin', key: 'v' };
  assert.equal(await linkToPaste(paste, clipboard), null);
  const url = 'https://example.test/bookmark';
  const bookmark = new ClipboardItem({ 'electron application/bookmark': { title: 'Bookmark', url } });
  const link = await linkToPaste(paste, { read: async () => [bookmark] });
  assert.equal(link, url);
  await contents.executeJavaScript("document.querySelector('form input').focus()");
  await contents.insertText(link);
  assert.equal(await contents.executeJavaScript("document.querySelector('form input').value"), url);
  await contents.executeJavaScript("document.querySelector('form').requestSubmit()");
  assert.deepEqual(await promise, ['smoke', url]);
  console.log('PASS Vue annotation, isolated preload, IPC, rich copy and bookmark paste', system ? '(system clipboard)' : '(in memory)');
  return window;
}

async function run() {
  await app.whenReady();
  console.log('Electron', process.versions.electron, 'Chromium', process.versions.chrome);
  const server = createServer((req, res) => {
    if (req.url === '/blocked') res.setHeader('Permissions-Policy', 'tools=()');
    res.writeHead(200, { 'content-type': 'text/html' }).end(fixture);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const local = 'http://127.0.0.1:' + server.address().port;
  const window = await desktopWindow();
  const partition = browserGuestPartition('probe');
  window.webContents.on('will-attach-webview', secureBrowserGuestAttachment);
  const attached = once(window.webContents, 'did-attach-webview');
  await window.webContents.executeJavaScript(`
    const view = document.createElement('webview');
    view.partition = ${JSON.stringify(partition)};
    view.src = 'about:blank';
    view.style.cssText = 'position:fixed;inset:0;width:100%;height:100%';
    document.body.append(view);
  `);
  const [, guest] = await attached;
  guest.session.setPermissionCheckHandler(() => false);
  guest.session.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
  let permissions;
  const policy = new BrowserToolPermissions(() => permissions, async value => { permissions = value; });
  const pane = new BrowserPane({ onAnnotation() {}, approveWebMcpTool: policy.approve });
  await pane.open(window, 'probe', PRIMARY_BROWSER_ID, local, '', guest.id);
  assert.equal(guest.getType(), 'webview');
  assert.equal(await guest.executeJavaScript('typeof require'), 'undefined');
  assert.equal(await guest.executeJavaScript('typeof navigator.modelContextTesting'), 'undefined');

  // loadURL can finish before the hidden guest has submitted its first frame.
  await new Promise(resolve => {
    guest.beginFrameSubscription(() => { guest.endFrameSubscription(); resolve(); });
    guest.invalidate();
  });
  await pane.copyScreenshot('probe', PRIMARY_BROWSER_ID);
  const png = await readClipboardPngBuffer(clipboard);
  assert.ok(png && !nativeImage.createFromBuffer(png).isEmpty());
  console.log('PASS browser screenshot copied and decoded by Korus');

  const mcp = new McpServer({ name: 'test-browser', version: '1' });
  const client = new Client({ name: 'test-agent', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  registerInAppBrowserTools(mcp, 'probe', {
    execute: ({ agentId, browserId, command, arguments: args }) => pane.execute(agentId, browserId, command, args),
  });
  await Promise.all([mcp.connect(a), client.connect(b)]);
  const list = async () => {
    const result = await client.callTool({ name: 'browser-list-tools', arguments: {} });
    assert.equal(result.isError, false, JSON.stringify(result.content));
    return result.structuredContent.tools;
  };
  const call = (id, input = {}) => client.callTool({ name: 'browser-call-tool', arguments: { id, input } });
  // Exercise the real host policy. Only the user's choice is simulated.
  let navigateDuringPrompt = false;
  ipcMain.handle(ipcChannels.browserResolveToolPermission, async (event, id, decision) => {
    if (navigateDuringPrompt) await pane.navigate('probe', PRIMARY_BROWSER_ID, local + '/another');
    await policy.resolve(event, id, decision);
  });
  await window.webContents.executeJavaScript(`
    window.grant = null;
    window.requests = [];
    window.app.onAppCommand(({ type, prompt }) => {
      if (type !== 'browser-tool-permission' || !prompt) return;
      window.requests.push(prompt);
      const allow = window.grant === prompt.origin;
      window.grant = null;
      window.app.browserResolveToolPermission(prompt.id, allow ? 'site' : 'deny');
    });
    void 0;
  `);
  const grant = origin => window.webContents.executeJavaScript(`window.grant = ${JSON.stringify(origin)}`);
  const tools = await list();
  const search = tools.find(t => t.name === 'search');
  assert.match((await call(search.id, { term: 'blocked' })).content[0].text, /denied/i);
  assert.equal(await guest.executeJavaScript("document.querySelector('input').value"), '');
  await grant(local);
  assert.deepEqual(tools.map(t => t.name).sort(), ['change', 'search']);
  const form = tools.find(t => t.name === 'search');
  assert.deepEqual(form.inputSchema.required, ['term']);
  const submitted = await call(form.id, { term: 'approved' });
  assert.deepEqual(submitted.structuredContent?.output, { term: 'approved', agent: true }, JSON.stringify(submitted.content));
  console.log('PASS default denial before field entry and approved declarative form submission');
  const change = tools.find(t => t.name === 'change');
  assert.equal(change.annotations.readOnly, true);
  const count = () => guest.executeJavaScript('window.calls');
  const invoke = () => call(change.id, { by: 2 });
  assert.equal(await count(), 0);
  await window.webContents.executeJavaScript("view.style.display = 'none'");
  pane.setVisible('probe', PRIMARY_BROWSER_ID, false);
  assert.deepEqual((await invoke()).structuredContent.output, { count: 2 });
  await window.webContents.executeJavaScript("view.style.display = 'block'");
  pane.setVisible('probe', PRIMARY_BROWSER_ID, true);
  assert.equal(await count(), 2);
  assert.equal(await window.webContents.executeJavaScript('window.requests.length'), 2);
  permissions = undefined;
  assert.match((await invoke()).content[0].text, /denied/i);
  assert.equal(await count(), 2);
  console.log('PASS site grant covers a second tool in the background, revocation blocks it');
  await guest.executeJavaScript('controller.abort()');
  assert.equal((await list()).some(t => t.name === 'change'), false);
  await guest.executeJavaScript('register()');
  const replacement = (await list()).find(t => t.name === 'change');
  await grant(local);
  assert.match((await invoke()).content[0].text, /stale/i);
  assert.equal(await count(), 2);
  navigateDuringPrompt = true;
  assert.match((await call(replacement.id, { by: 2 })).content[0].text, /stale/i);
  assert.equal(await count(), 0);
  navigateDuringPrompt = false;
  assert.equal(permissions, undefined);
  console.log('PASS stale tool after re-registration and navigation during approval');
  await pane.navigate('probe', PRIMARY_BROWSER_ID, local + '/blocked');
  assert.deepEqual(await list(), []);
  console.log('PASS site Permissions-Policy: tools=()');
  server.close();

  if (process.argv.includes('--studio')) {
    await pane.navigate('probe', PRIMARY_BROWSER_ID, studio);
    // Exactly one discovery, as an agent would do immediately after browser-open.
    const start = performance.now();
    const catalog = await list();
    console.log('Initial discovery took', Math.round(performance.now() - start), 'ms');
    assert.ok(catalog.some(t => t.name === 'status'), 'Missing status on first discovery');
    console.log('Studio', catalog.length, 'tools', catalog.map(t => t.name));
    const status = catalog.find(t => t.name === 'status');
    assert.match((await call(status.id)).content[0].text, /denied/i);
    await grant(studio);
    const result = await call(status.id);
    assert.equal(result.isError, false, JSON.stringify(result.content));
    const { entityCount, availableMaterialPresetCount, revision, runtime } = result.structuredContent.output;
    assert.ok(Number.isInteger(entityCount));
    console.log('PASS Studio status denied then approved', { entityCount, availableMaterialPresetCount, revision, backend: runtime.backend });
  }
  await client.close();
  await mcp.close();
  await pane.closeAll();
  window.destroy();
}

app.dock?.hide();
run().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
