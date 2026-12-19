import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProviderDrivers } from '../driver-rpc';
import { codexHarnessOptions, createClaudeDriver, prepareGeneration, reviewScope } from '../harness-drivers';
import { plainTextGenerationPrompt, sessionHandoff } from '../agents/prompts';
import { createScriptedHarness } from '@korus-dev/multi-agent-sdk/testing';
import { defaultProviderCapabilities } from '@workspace/core/provider-capabilities';
import type { ProviderTextGenerationInput } from '@workspace/core/provider-driver';
import { scriptedDriver, sessionAgent } from './support/scripted-driver';
import { product } from '@workspace/core/product';
import { decodeAppBackendEvent } from '@workspace/core/backend-protocol/events';
import { AgentRegistry, HarnessAgentDriver } from '../harness-agent-driver';

const opened: Array<{ close(): Promise<void> }> = [];
afterEach(async () => { for (const driver of opened.splice(0)) await driver.close(); });

describe('Korus provider drivers over the SDK Harness', () => {
  it('creates a driver for every provider without starting any runtime', () => {
    const drivers = createDefaultProviderDrivers({});
    opened.push(...drivers.values());
    expect([...drivers.keys()].sort()).toStrictEqual(['antigravity', 'claude', 'codex', 'cursor']);
    for (const [provider, driver] of drivers) {
      expect(driver.provider).toBe(provider);
      expect(driver.getRuntimeStatus()).toMatchObject({ provider });
    }
  });

  it('reports provider capabilities Korus layers its own review and share rules over', () => {
    const drivers = createDefaultProviderDrivers({});
    opened.push(...drivers.values());
    const agent = { id: 'a', name: 'A', folder: '/work', provider: 'cursor', status: { type: 'idle' }, avatar: 'A', createdAt: '', updatedAt: '' } as never;
    expect(drivers.get('cursor')!.getCapabilities(agent)).toMatchObject({ codeReview: true, planReview: true, conversationShare: false });
    expect(drivers.get('claude')!.getCapabilities({ ...(agent as object), provider: 'claude' } as never)).toMatchObject({ codeReview: true, conversationShare: true });
  });

  const icons = { name: 'diagram_icons_a1', url: 'http://127.0.0.1:4000/mcp/abc', enabledTools: ['fetch_tech_icon'] } as const;
  const reviewServer = {
    name: 'korus', url: 'http://review',
    enabledTools: ['read-skill', 'report_finding', 'update_finding', 'delete_finding', 'finish_review_round', 'send-message', 'finish_turn'],
  };
  it.each([
    [false, false, {}],
    [true, false, { approval: 'auto' }],
    [false, true, { required: true }],
    [true, true, { approval: 'auto', required: true }],
  ] as const)('applies MCP auto approval (%s) and required servers (%s) independently', (mcpAutoApproval, mcpRequiredServers, policy) => {
    const capabilities = () => ({ mcpAutoApproval, mcpRequiredServers, structuredOutput: true });
    expect(reviewScope(capabilities)(reviewServer.url)).toStrictEqual({ id: reviewServer.url, mcpServers: [{ ...reviewServer, ...policy }] });
    const prepared = prepareGeneration('cursor', capabilities)({} as never, { cwd: '/repo', prompt: 'Draw', mcpServers: [icons] });
    expect(prepared.mcpServers).toStrictEqual([{ ...icons, ...policy }]);
  });

  it('uses the current review endpoint exclusively until the review ends', () => {
    const agents = new AgentRegistry();
    agents.set({ id: 'reviewer', name: 'Reviewer' } as never);
    let reviewUrl: string | undefined = 'http://review';
    const options = codexHarnessOptions({ appMcpServerUrl: 'http://app', hostedMcpServerUrls: () => ({ github: 'http://github' }), reviewMcpServerUrl: () => reviewUrl }, agents,
      () => ({ mcpAutoApproval: true, mcpRequiredServers: true, mcpAlwaysLoad: true, structuredOutput: false }));
    const endpoints = () => options.mcpServers!({ id: 'reviewer' } as never);
    const server = { ...reviewServer, url: 'http://review/?catalog=review', approval: 'auto', required: true, alwaysLoad: true };
    expect(endpoints()).toStrictEqual([server]);
    // Recreated review endpoints must be used even when history is loaded before the next round.
    reviewUrl = 'http://restored-review';
    expect(endpoints()).toStrictEqual([{ ...server, url: 'http://restored-review/?catalog=review' }]);
    reviewUrl = undefined;
    for (const id of ['reviewer', 'other']) {
      agents.set({ id, name: id } as never);
      const servers = options.mcpServers!({ id } as never);
      expect(servers.map(server => new URL(server.url).searchParams.get('agentId'))).toEqual([id, id, id]);
      expect(servers.at(-1)).toStrictEqual({ name: 'github', url: `http://github/?agentId=${id}` });
    }
  });

  it('gives every harness, Codex included, Korus\'s own plugin and tool title handling', () => {
    let computerUseEnabled = true;
    const codex = codexHarnessOptions({ pluginSettings: () => ({ computerUseEnabled, chromeEnabled: false }) }, new AgentRegistry());

    expect(codex.isAppPlugin?.('korus-computer-use')).toBe(true);
    const selected = () => codex.formatPrompt?.('Open Safari', [{ type: 'mention', kind: 'plugin', id: 'korus-computer-use', value: 'computer-use', label: '@Computer Use' }]);
    expect(selected()).toContain('cujs');
    computerUseEnabled = false;
    expect(selected()).not.toContain('cujs');
    expect(codex.presentToolCall?.({ server: product.mcpServerName, tool: 'computer_use_stop', input: {}, state: 'completed' })).toBe('Stopped the local Computer Use session');
  });

  it('keeps plan capture wording in Korus, not the SDK', async () => {
    let captured: Parameters<Parameters<typeof createClaudeDriver>[1] & {}>[1] | undefined;
    const driver = createClaudeDriver({}, (provider, options) => { captured = options; return createScriptedHarness(provider as 'claude').harness; });
    opened.push(driver);
    expect(captured?.claude?.decideTool?.('ExitPlanMode', {})).toMatchObject({ behavior: 'deny', message: expect.stringContaining('proposed plan') });
    expect(captured?.claude?.decideTool?.('Bash', {})).toBeUndefined();
    expect(sessionHandoff.request).toContain('Prepare a handoff');
    expect(sessionHandoff.continuation('NOTES')).toContain('NOTES');
  });

  it('reads banked resets through the harness that offers them', async () => {
    const { driver, script } = scriptedDriver('codex', { capabilities: { bankedResets: true } });
    const resets = { status: 'ready', summary: { availableCount: '1' }, accountCredits: { balance: '12', unlimited: false } };
    script.on('getBankedResets', (async () => resets) as never);
    script.on('useBankedReset', (async () => ({ status: 'redeemed' })) as never);
    expect(await driver.getBankedResets!()).toStrictEqual(resets);
    expect(await driver.useBankedReset!({ token: 't' } as never)).toStrictEqual({ status: 'redeemed' });
    // A harness without them says so instead of failing.
    const other = scriptedDriver('codex', { capabilities: { bankedResets: false } }).driver;
    expect(await other.getBankedResets!()).toStrictEqual({ status: 'unsupported' });
  });

  it('offers the permissions the harness offers, in Korus words, with the harness deciding which are dangerous', () => {
    const { driver } = scriptedDriver('cursor', { capabilities: { permissionModes: [{ id: 'default' }, { id: 'yolo', dangerous: true }] } });
    const { label, description } = defaultProviderCapabilities('cursor').permissionModes!.find(mode => mode.id === 'default')!;
    expect(driver.getRuntimeStatus().capabilities!.permissionModes).toStrictEqual([
      { id: 'default', label, ...(description ? { description } : {}) },
      { id: 'yolo', label: 'yolo', dangerous: true },
    ]);
  });

  it('follows what the running harness reports, not what the table says for its name', async () => {
    const { driver, script } = scriptedDriver('cursor', { capabilities: { mcpAutoApproval: true, mcpRequiredServers: true, structuredOutput: true, remoteControl: true, accountUsage: false } });
    const capabilities = driver.getRuntimeStatus().capabilities!;
    expect(capabilities).toMatchObject({ remoteControl: true, accountUsage: false });
    // Korus describes permissions with its own labels.
    expect(capabilities.permissionModes?.[0]).toHaveProperty('label');
    script.on('generateText', (async (_context: unknown, input: unknown) => { generated.push(input); return { text: 'ok' }; }) as never);
    const generated: unknown[] = [];
    const agent = { id: 'a', name: 'A', avatar: 'A', folder: '/repo', provider: 'cursor', status: { type: 'idle' }, createdAt: '', updatedAt: '' } as never;
    await driver.generateText!(agent, { cwd: '/repo', prompt: 'Write it', outputSchema: { type: 'object' } } as never);
    expect(generated[0]).toMatchObject({ prompt: 'Write it', outputSchema: { type: 'object' } });
  });

  it('sends a schema when supported and otherwise incorporates it into the prompt', () => {
    const input = { cwd: '/repo', prompt: 'Write it', developerInstructions: 'Be brief.', outputSchema: { type: 'object' }, mcpServers: [icons], complexity: 'simple' } as const;
    const prepared = (structuredOutput: boolean) => prepareGeneration('cursor', () => ({
      structuredOutput, mcpAutoApproval: false, mcpRequiredServers: false,
    }))({} as never, input) as ProviderTextGenerationInput & { selectModel: (models: unknown[]) => unknown };
    const structured = prepared(true);
    const plain = prepared(false);
    expect(structured).toMatchObject({ prompt: 'Write it', developerInstructions: 'Be brief.', outputSchema: { type: 'object' } });
    expect(plain.prompt).toBe('Be brief.\n\nReturn only the requested text. The supplied MCP tools are available; workspace tools are disabled.\n\nReturn JSON matching this schema: {"type":"object"}\n\nWrite it');
    expect(plain).not.toHaveProperty('outputSchema');
    expect(plain.developerInstructions).toBeUndefined();
    const model = { id: 'm', model: 'm', displayName: 'M', isDefault: true };
    for (const result of [structured, plain]) expect(result.selectModel([model])).toStrictEqual({ model: 'm' });
  });

  it('asks in words for what a harness without structured output cannot be given', () => {
    const base = { prompt: 'Write it', hasMcpServers: false };
    expect(plainTextGenerationPrompt({ ...base })).toBe('Return only the requested text. Do not call tools.\n\nWrite it');
    expect(plainTextGenerationPrompt({ ...base, developerInstructions: 'Be brief.' })).toMatch(/^Be brief\.\n\nReturn only the requested text/);
    expect(plainTextGenerationPrompt({ ...base, outputSchema: { type: 'object' } })).toContain('Return JSON matching this schema: {"type":"object"}');
  });

  it('delegates to a worktree through a native fork, or returns null so Korus hands off instead', async () => {
    const agent = { id: 'agent-a', name: 'A', avatar: 'A', folder: '/repo', provider: 'codex', providerSession: { kind: 'codex', conversationId: 't' }, status: { type: 'idle' }, createdAt: '', updatedAt: '' } as never;
    const worker = { ...(agent as object), id: 'worker', folder: '/repo-worktree', providerSession: undefined } as never;
    const { driver, script } = scriptedDriver('codex', { capabilities: { conversationFork: true } });
    script.on('forkConversation', () => ({ providerSession: { kind: 'codex', conversationId: 'forked' }, forkedFromTurnId: 'turn-1' }));
    await expect(driver.forkWorktreeConversation!(agent, worker)).resolves.toStrictEqual({ providerSession: { kind: 'codex', conversationId: 'forked' } });
    expect(script.calls('forkConversation')[0]?.args[1]).toMatchObject({ id: 'worker', folder: '/repo-worktree' });
    script.on('forkConversation', () => null);
    await expect(driver.forkWorktreeConversation!(agent, worker)).resolves.toBeNull();
    await expect(driver.forkConversation!(agent, worker)).rejects.toThrow('cannot fork this conversation right now');
    const unsupported = scriptedDriver('codex', { capabilities: { conversationFork: false } });
    await expect(unsupported.driver.forkWorktreeConversation!(agent, worker)).resolves.toBeNull();
    expect(unsupported.script.calls('forkConversation')).toStrictEqual([]);
  });

  it('runs an agent with the harness\'s own default when its saved permission is no longer offered', async () => {
    const { driver, script } = scriptedDriver('antigravity', { capabilities: { permissionModes: [{ id: 'default' }, { id: 'accept-edits' }] } });
    const agent = (permission: string) => ({ id: 'agent-a', name: 'A', avatar: 'A', folder: '/repo', provider: 'antigravity', providerDefaults: { kind: 'antigravity', model: 'gemini', permission }, status: { type: 'idle' }, createdAt: '', updatedAt: '' }) as never;
    const sent: unknown[] = [];
    script.on('sendPrompt', (async (context: { providerDefaults?: unknown }) => { sent.push(structuredClone(context.providerDefaults)); return { providerSession: { kind: 'antigravity', conversationId: 's' } }; }) as never);
    await driver.sendPrompt(agent('auto_edit'), 'hello');
    await driver.sendPrompt(agent('accept-edits'), 'again');
    expect(sent).toStrictEqual([{ kind: 'antigravity', model: 'gemini' }, { kind: 'antigravity', model: 'gemini', permission: 'accept-edits' }]);
  });

  it('publishes the conversation as neutral session state: a snapshot to start from, then patches', async () => {
    const { driver, script } = scriptedDriver('codex');
    const agent = { id: 'agent-a', name: 'A', avatar: 'A', folder: '/repo', provider: 'codex', providerSession: { kind: 'codex', conversationId: 's' }, status: { type: 'idle' }, createdAt: '', updatedAt: '' } as never;
    const seen: Array<{ type: string; agentId?: string; payload?: unknown }> = [];
    driver.onEvent(event => { if (event.type.startsWith('conversation.session')) seen.push(event as never); });
    await driver.loadConversation!(agent);
    script.emit({ type: 'agent.updated', agentId: 'agent-a', provider: 'codex', payload: { id: 'agent-a', conversationTitle: 'Release' } } as never);
    expect(seen.map(event => event.type)).toStrictEqual(['conversation.sessionSnapshot', 'conversation.sessionPatch']);
    expect(seen[0]).toMatchObject({ agentId: 'agent-a', provider: 'codex', payload: { conversation: 's', snapshot: { revision: 0 } } });
    expect(seen[1]).toMatchObject({ payload: { conversation: 's', patch: { revision: 1, ops: [{ op: 'set', key: 'title', value: 'Release' }] } } });
    seen.length = 0;
    await driver.loadConversation!(agent);
    expect(seen).toMatchObject([{ type: 'conversation.sessionSnapshot', payload: { snapshot: { revision: 1, state: { title: 'Release' } } } }]);
  });

  it('publishes the notices clients can read and keeps the others from taking a place in the event sequence', async () => {
    const { driver, script } = scriptedDriver('codex');
    const seen: unknown[] = [];
    driver.onEvent(event => seen.push(event));
    const decoded: unknown[] = [];

    // A harness notice that is not part of the app's event contract, such as Codex remote control pairing.
    script.emit({ type: 'remoteControl.statusChanged', provider: 'codex', payload: { status: 'disabled' }, occurredAt: '2026-11-22T00:00:00Z' });
    script.emit({ type: 'provider.statusChanged', provider: 'codex', payload: { provider: 'codex', status: 'running' }, occurredAt: '2026-11-22T00:00:01Z' });
    await vi.waitFor(() => expect(seen).toHaveLength(1));

    // Everything the driver publishes is an event a client of this build decodes; anything else would read as a gap.
    for (const event of seen) decoded.push(decodeAppBackendEvent({ ...(event as object), seq: 1 }));
    expect(decoded).toMatchObject([{ type: 'provider.statusChanged' }]);
  });

  function driverWithHarnessEvents() {
    const { harness } = createScriptedHarness('codex');
    const subscribe = vi.spyOn(harness, 'onEvent');
    const driver = new HarnessAgentDriver('codex', harness);
    opened.push(driver);
    return { driver, harness, notify: subscribe.mock.calls[0]![0] };
  }

  it('attributes review usage to the owner without losing the review session or turn', () => {
    const { driver, notify } = driverWithHarnessEvents();
    const usage = vi.fn();
    driver.onUsage(usage);
    const observation = { agentId: 'owner:scope:review', sessionId: 'review', turnId: 'turn', provider: 'codex', phase: 'completed' as const, at: 123, model: null };
    notify({ type: 'usage.observed', observation });
    expect(usage).toHaveBeenCalledExactlyOnceWith({ ...observation, agentId: 'owner' });
  });

  it('routes activity and a requested recovery snapshot to the session owner', async () => {
    const { driver, harness, notify } = driverWithHarnessEvents();
    const load = vi.spyOn(harness, 'loadConversation');
    const agent = sessionAgent();
    await driver.loadConversation(agent);
    const [session] = load.mock.calls[0]!;
    const seen = vi.fn();
    driver.onEvent(seen);
    notify({ type: 'turn.started', session, turnId: 'turn', conversationId: 'conversation-a' });
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ type: 'turn.started', agentId: agent.id, turnId: 'turn', conversationId: 'conversation-a' }));

    notify({ type: 'recovery.required', session, reason: 'stream gap' });
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenLastCalledWith(session);
    await vi.waitFor(() => expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'conversation.sessionSnapshot', agentId: agent.id })));
  });

  it('starts readers over when a fresh agent adopts its conversation, without asking them to reload', async () => {
    const { driver, script } = scriptedDriver('codex');
    const agent = { id: 'agent-a', name: 'A', avatar: 'A', folder: '/repo', provider: 'codex', status: { type: 'idle' }, createdAt: '', updatedAt: '' } as never;
    const seen: Array<{ type: string; payload: { conversation: string | null; epoch: string } }> = [];
    driver.onEvent(event => { if (event.type.startsWith('conversation.session')) seen.push(event as never); });
    script.on('sendPrompt', (async (context: { id: string }) => {
      script.emit({ type: 'agent.updated', agentId: context.id, provider: 'codex', payload: { id: context.id, conversationTitle: 'Before admission' } } as never);
      return { providerSession: { kind: 'codex', conversationId: 't' }, turnId: 'turn-1' };
    }) as never);
    await driver.sendPrompt(agent, 'Hello');
    script.emit({ type: 'agent.updated', agentId: 'agent-a', provider: 'codex', payload: { id: 'agent-a', conversationTitle: 'After admission' } } as never);
    script.emit({ type: 'agent.updated', agentId: 'agent-a', provider: 'codex', payload: { id: 'agent-a', conversationTitle: 'Streaming' } } as never);
    expect(seen.map(event => [event.type, event.payload.conversation])).toStrictEqual([
      ['conversation.sessionSnapshot', null], ['conversation.sessionSnapshot', 't'], ['conversation.sessionPatch', 't'],
    ]);
    expect(new Set(seen.map(event => event.payload.epoch)).size).toBe(1);
  });

  it('releases the scoped reviewer without disposing the owner or another saved conversation', async () => {
    const { driver, script, admit } = scriptedDriver('codex');
    opened.push(driver);
    const agent = { id: 'owner', name: 'A', folder: '/repo', provider: 'codex', providerSession: { kind: 'codex', conversationId: 'main' }, status: { type: 'idle' }, createdAt: '', updatedAt: '' } as const;
    await admit(agent);
    const review = await driver.runCodeReview!(agent, { prompt: 'Check', cwd: '/repo', reviewMcpServerUrl: 'http://review' });
    await driver.disposeCodeReview!(agent, review.reviewerSession!);
    expect(script.calls('disposeScopedSession').map(call => call.args[0])).toMatchObject([{ providerSession: review.reviewerSession }]);
    await expect(driver.disposeCodeReview!(agent, { kind: 'codex', conversationId: 'unrelated' })).rejects.toThrow('session changed');
    expect(script.calls('disposeScopedSession')).toHaveLength(1);
  });

  it('closes an agent that ran a review, and one whose review failed, leaving nothing open under its name', async () => {
    const { driver, script } = scriptedDriver('claude');
    opened.push(driver);
    const agent = { id: 'agent-a', name: 'A', avatar: 'A', folder: '/repo', provider: 'claude', providerSession: { kind: 'claude', conversationId: 's', transport: 'stdio' }, status: { type: 'idle' }, createdAt: '', updatedAt: '' } as never;
    script.on('executeScopedPrompt', (async () => ({ text: 'ok', session: { kind: 'claude', conversationId: 'review', transport: 'stdio' } })) as never);
    await driver.executeScopedPrompt!(agent, { prompt: 'x', cwd: '/repo', scope: { id: 's' } });
    script.on('executeScopedPrompt', (async () => { throw new Error('Scoped execution was interrupted.'); }) as never);
    await expect(driver.executeScopedPrompt!(agent, { prompt: 'x', cwd: '/repo', scope: { id: 's' } })).rejects.toThrow('interrupted');
    await expect(driver.releaseConversation!('agent-a')).resolves.toBeUndefined();
    // The agent can be used again: nothing of it is still open in the harness.
    expect(() => driver.getCapabilities(agent)).not.toThrow();
    await expect(driver.releaseConversation!('agent-a')).resolves.toBeUndefined();
  });

  it('reports a scope\'s run as interrupted only once the run has unwound, so its conversation can then be put away', async () => {
    const { driver, script } = scriptedDriver('codex');
    opened.push(driver);
    const agent = { id: 'agent-a', name: 'A', avatar: 'A', folder: '/repo', provider: 'codex', providerSession: { kind: 'codex', conversationId: 't' }, status: { type: 'working' }, createdAt: '', updatedAt: '' } as never;
    let stop!: (error: Error) => void;
    const order: string[] = [];
    script.on('executeScopedPrompt', (() => new Promise((_resolve, reject) => { stop = reject; })) as never);
    const run = driver.executeScopedPrompt!(agent, { prompt: 'x', cwd: '/repo', scope: { id: 's' } }).catch(() => { order.push('run ended'); });
    await vi.waitFor(() => expect(stop).toBeDefined());
    const interrupted = driver.interrupt(agent).then(() => { order.push('interrupt returned'); });
    await new Promise(resolve => setTimeout(resolve, 20));
    // The harness acknowledged the interrupt, but the run is still closing down its conversation.
    expect(order).toStrictEqual([]);
    stop(new Error('Scoped execution was interrupted.'));
    await Promise.all([run, interrupted]);
    expect(order).toStrictEqual(['run ended', 'interrupt returned']);
  });

  it('answers a history load from the scope an agent is running instead of loading its conversation a second time', async () => {
    const { driver, script } = scriptedDriver('codex');
    opened.push(driver);
    const agent = { id: 'agent-a', name: 'A', avatar: 'A', folder: '/repo', provider: 'codex', status: { type: 'working' }, createdAt: '', updatedAt: '' } as never;
    let finish!: (value: unknown) => void;
    script.on('executeScopedPrompt', ((context: { id: string }) => {
      script.emit({ type: 'agent.updated', agentId: context.id, provider: 'codex', payload: { id: context.id, conversationTitle: 'Review' } } as never);
      return new Promise(resolve => { finish = resolve; });
    }) as never);
    const run = driver.executeScopedPrompt!(agent, { prompt: 'x', cwd: '/repo', scope: { id: 's' } });
    await vi.waitFor(() => expect(finish).toBeDefined());
    const seen: Array<{ type: string; payload: { snapshot?: { state: { title: string | null } } } }> = [];
    driver.onEvent(event => { if (event.type.startsWith('conversation.session')) seen.push(event as never); });
    // The agent's record has adopted the review's conversation; a reader asks for its history while the review runs.
    await expect(driver.loadConversation!({ ...(agent as object), providerSession: { kind: 'codex', conversationId: 'review' } } as never)).resolves.not.toThrow();
    expect(script.calls('loadConversation')).toHaveLength(0);
    expect(seen).toMatchObject([{ type: 'conversation.sessionSnapshot', payload: { snapshot: { state: { title: 'Review' } } } }]);
    finish({ text: 'ok', session: { kind: 'codex', conversationId: 'review' } });
    await run;
  });

  it('publishes one conversation per agent: the scope it runs, then its own conversation again', async () => {
    const { driver, script } = scriptedDriver('codex');
    const agent = { id: 'agent-a', name: 'A', avatar: 'A', folder: '/repo', provider: 'codex', providerSession: { kind: 'codex', conversationId: 't' }, status: { type: 'idle' }, createdAt: '', updatedAt: '' } as never;
    await driver.loadConversation!(agent);
    const seen: Array<{ type: string; payload: { epoch: string; snapshot?: { state: { title: string | null } } } }> = [];
    driver.onEvent(event => { if (event.type.startsWith('conversation.session')) seen.push(event as never); });
    script.on('executeScopedPrompt', (async (context: { id: string }) => {
      script.emit({ type: 'agent.updated', agentId: context.id, provider: 'codex', payload: { id: context.id, conversationTitle: 'Review' } } as never);
      // The agent's own conversation changes meanwhile; readers keep seeing the scope it runs.
      script.emit({ type: 'agent.updated', agentId: 'agent-a', provider: 'codex', payload: { id: 'agent-a', conversationTitle: 'Main' } } as never);
      script.emit({ type: 'agent.updated', agentId: context.id, provider: 'codex', payload: { id: context.id, conversationTitle: 'Review done' } } as never);
      return { text: 'ok', session: { kind: 'codex', conversationId: 'review' } };
    }) as never);
    await driver.executeScopedPrompt!(agent, { prompt: 'x', cwd: '/repo', scope: { id: 's' } });
    expect(seen.map(event => event.type)).toStrictEqual(['conversation.sessionSnapshot', 'conversation.sessionPatch', 'conversation.sessionSnapshot']);
    expect(seen[0]!.payload.epoch).not.toBe(seen[2]!.payload.epoch);
    expect(seen[2]!.payload.snapshot?.state.title).toBe('Main');
  });

  it('publishes a scoped run as its agent, unless the run is silent', async () => {
    const { driver, script } = scriptedDriver('codex');
    const agent = { id: 'agent-a', name: 'A', avatar: 'A', folder: '/repo', provider: 'codex', providerSession: { kind: 'codex', conversationId: 't' }, status: { type: 'idle' }, createdAt: '', updatedAt: '' } as never;
    await driver.loadConversation!(agent);
    script.on('executeScopedPrompt', async (context: { id: string }) => {
      script.emit({ type: 'agent.statusChanged', agentId: context.id, provider: 'codex', payload: { type: 'working' } } as never);
      return { text: 'ok', session: { kind: 'codex', conversationId: 't' } };
    });
    const seen: Array<{ agentId?: string }> = [];
    driver.onEvent(event => seen.push(event as { agentId?: string }));
    await driver.executeScopedPrompt!(agent, { prompt: 'x', cwd: '/repo', scope: { id: 's' } });
    expect(seen.map(event => event.agentId)).toStrictEqual(['agent-a']);
    seen.length = 0;
    await driver.executeScopedPrompt!(agent, { prompt: 'x', cwd: '/repo', scope: { id: 's' }, silent: true });
    expect(seen).toStrictEqual([]);
  });
});
