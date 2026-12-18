import { product } from '@workspace/core/product';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInitialSnapshot } from '@workspace/core/snapshot';
import type { Agent } from '@workspace/core/contracts';
import type { AgentProviderDriver } from '@workspace/core/provider-driver';
import type { DelegatedTask } from '@workspace/core/delegated-task';
import { backendMethods } from '@workspace/core/backend-protocol/methods';
import { DurableTaskService } from '../../agents/durable-task-service';
import { AppStateStore } from '../../persistence/store';
import { ProviderDriverRpc } from '../../driver-rpc';
import { AppBackendServer } from '../../server';
import { AppMcpService } from '../service';
import { createTaskToolModuleProvider } from '../task-tools';
import { createScriptedHarness } from '@korus-dev/multi-agent-sdk/testing';
import { createAntigravityDriver } from '../../harness-drivers';
import { scriptedDriver } from '../../__tests__/support/scripted-driver';
import { turnCompleted, turnStarted } from '../../__tests__/support/conversation-activity';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function setup(parentProvider: 'codex' | 'claude') {
  const home = await mkdtemp(path.join(os.tmpdir(), 'app-task-mcp-'));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const store = new AppStateStore(home);
  const snapshot = createInitialSnapshot();
  snapshot.general.claudeCodeEnabled = true;
  snapshot.providerConnections = (['codex', 'claude'] as const).map(provider => ({ provider: provider, installed: true, connected: true, checking: false }));
  const parent = snapshot.agents[0]!;
  parent.provider = parentProvider;
  parent.providerSession = parentProvider === 'codex' ? { kind: 'codex', conversationId: 'codex-parent' } : { kind: 'claude', conversationId: 'claude-parent', transport: 'stdio' };
  parent.status = { type: 'idle' };
  const codex = scriptedDriver('codex', { capabilities: { goals: true, planMode: 'native' } });
  const claude = scriptedDriver('claude', { capabilities: { goals: true, planMode: 'prompted' } });
  const rpc = new ProviderDriverRpc(new Map<'codex' | 'claude', AgentProviderDriver>([['codex', codex.driver], ['claude', claude.driver]]));
  const finish = (task: DelegatedTask, status: 'completed' | 'failed' | 'interrupted' = 'completed') => {
    const { providerSession, turnId } = task.acceptance!;
    server.emitEvent(turnCompleted(task.workerAgentId, turnId!, { provider: providerSession.kind, conversationId: providerSession.conversationId, status }));
  };

  let mcp!: AppMcpService;
  let server!: AppBackendServer;
  const tasks = new DurableTaskService({ tasks: [], save: data => store.saveTasks(data), agent: id => snapshot.agents.find(agent => agent.id === id), send: async (agent, prompt, goal, planMode) => {
    const receipt = await server.sendTaskPrompt(agent, prompt, goal, planMode);
    await store.save(snapshot);
    return receipt;
  }, interrupt: (agent, expectedTurnId) => rpc.handle(backendMethods.driverInterrupt, { agent, expectedTurnId }), onError: error => { throw error; } });
  mcp = new AppMcpService({ snapshot, tasks, persistSnapshot: () => store.save(snapshot), toolModuleProviders: [createTaskToolModuleProvider(tasks)] });
  server = new AppBackendServer({ version: 'test', snapshot, tasks, driverRpc: rpc, onBackendEventApplied: event => tasks.handleEvent(event) });
  for (const { script, provider } of [codex, claude]) {
    let sequence = 0;
    script.on('sendPrompt', ({ id, providerSession }: Agent) => {
      const conversationId = providerSession?.conversationId ?? id + '-session';
      const turnId = 'turn-' + ++sequence;
      server.emitEvent(turnStarted(id, turnId, { provider, conversationId }));
      return { providerSession: providerSession ?? { kind: provider, conversationId, ...(provider === 'claude' ? { transport: 'stdio' } : {}) }, turnId };
    });
  }
  mcp.setDriverRpc(rpc);
  mcp.setEventSink(event => server.emitEvent(event));
  const url = await mcp.start();
  cleanup.push(async () => { tasks.close(); await mcp.stop(); await server.close(); await store.save(snapshot); });
  async function call(agentId: string, name: string, args: unknown) {
    const target = new URL(url); target.searchParams.set('agentId', agentId);
    const response = await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 'request', method: 'tools/call', params: { name, arguments: args } }) });
    const text = await response.text();
    return JSON.parse(text.startsWith('event:') ? text.split('\n').find(line => line.startsWith('data: '))!.slice(6) : text).result;
  }
  return { tasks, store, snapshot, parent, server, call, codex, claude, finish, rpc, url };
}

describe('durable tasks through authenticated MCP and scripted harnesses', () => {
  it('tracks and retries each target independently while applying shared Plan defaults and provider-specific overrides', async () => {
    const f = await setup('codex');
    const input = { planMode: true, selection: { model: 'codex-only-model', reasoningEffort: 'high' }, targets: [
      { repoPath: '/api', prompt: 'Plan the API.', requestId: 'api', task: { title: 'API', doneWhen: 'Plan approved' } },
      { repoPath: '/web', prompt: 'Inspect the client.', planMode: false, selection: { provider: 'claude' }, requestId: 'web', task: { title: 'Client', doneWhen: 'Inspection complete' } },
    ] };
    const result = (await f.call(f.parent.id, 'create-agent', input)).structuredContent;
    expect(result).toMatchObject({ success: true, results: [{ success: true, taskId: expect.any(String) }, { success: true, taskId: expect.any(String) }] });
    expect(f.codex.sentPrompts()[0]?.options?.planMode).toBe(true);
    expect(f.claude.sentPrompts()[0]?.options?.planMode).toBe(false);
    const workers = result.results.map((entry: { agentId: string }) => f.snapshot.agents.find(agent => agent.id === entry.agentId)!);
    expect(workers[0].providerDefaults).toMatchObject({ kind: 'codex', model: 'codex-only-model' });
    expect(workers[1].providerDefaults?.model).not.toBe('codex-only-model');
    const saved = await f.store.loadTasks();
    expect(saved.map(task => task.requestId)).toStrictEqual(['api', 'web']);
    expect(new Set(saved.map(task => task.workerAgentId)).size).toBe(2);
    const count = f.snapshot.agents.length;
    const retry = (await f.call(f.parent.id, 'create-agent', input)).structuredContent;
    expect(retry.results.map((entry: { taskId: string }) => entry.taskId)).toStrictEqual(result.results.map((entry: { taskId: string }) => entry.taskId));
    expect(f.snapshot.agents).toHaveLength(count);
    expect(f.codex.sentPrompts()).toHaveLength(1);
    expect(f.claude.sentPrompts()).toHaveLength(1);
  });

  it.each([undefined, false])('keeps startup out of Plan and Goal modes without an explicit opt-in (%s)', async planMode => {
    const f = await setup('codex');
    const created = await f.call(f.parent.id, 'create-agent', { repoPath: '/repo', prompt: 'Perform the assignment', ...(planMode === undefined ? {} : { planMode }) });
    expect(created.isError).toBe(false);
    expect(f.codex.sentPrompts()).toMatchObject([{ options: { planMode: false } }]);
    expect(f.codex.calls('setGoal')).toEqual([]);
  });

  it.each([
    { provider: 'codex', durable: false }, { provider: 'codex', durable: true },
    { provider: 'claude', durable: false }, { provider: 'claude', durable: true },
  ] as const)('starts the first prompt in Plan mode and waits for approval ($provider, durable: $durable)', async ({ provider: backend, durable }) => {
    const f = await setup('codex');
    const harness = f[backend];
    const input = { repoPath: '/repo', prompt: 'Plan the assignment before implementing', planMode: true,
      ...(durable ? { requestId: 'plan-worker', task: { title: 'Planned assignment', doneWhen: 'Implemented and verified' } } : {}), selection: { provider: backend } };
    const created = await f.call(f.parent.id, 'create-agent', input);
    expect(created.isError).toBe(false);
    expect(created.structuredContent.promptSubmitted).toBe(true);
    const worker = f.snapshot.agents.find(agent => agent.id === created.structuredContent.agentId)!;
    expect(worker.goal).toBeUndefined();
    expect(harness.sentPrompts()).toMatchObject([{ prompt: expect.stringContaining('Plan the assignment'), options: { planMode: true } }]);
    expect(harness.calls('setGoal')).toEqual([]);
    harness.proposePlan(worker.id, 'turn-1', '# Proposal\n\nImplement after approval.');
    f.server.emitEvent(turnCompleted(worker.id, 'turn-1', { provider: backend, conversationId: worker.providerSession!.conversationId }));
    harness.script.emit({ type: 'agent.statusChanged', agentId: worker.id, provider: backend, payload: { type: 'idle' } });
    await vi.waitFor(() => expect(worker.planReview).toMatchObject({ status: 'pending', markdown: '# Proposal\n\nImplement after approval.' }));
    await vi.waitFor(() => expect(worker.status.type).toBe('idle'));
    if (durable) {
      await vi.waitFor(async () => expect((await f.store.loadTasks())[0]).toMatchObject({ planMode: true, state: 'needs-input' }));
      expect(f.tasks.list(f.parent.id)[0]!.delivery).toBeUndefined();
      const retry = await f.call(f.parent.id, 'create-agent', input);
      expect(retry.structuredContent.agentId).toBe(worker.id);
    }
    expect(harness.sentPrompts()).toHaveLength(1);
    const approving = f.server.handleMessage({ jsonrpc: '2.0', id: 'approve', method: 'agent/planReview/respond', params: {
      agentId: worker.id, response: { reviewId: worker.planReview!.id, resolution: 'accept' },
    } });
    expect(await approving).not.toHaveProperty('error');
    expect(worker.planReview!.status).toBe('accept');
    expect(harness.sentPrompts()[1]).toMatchObject({ prompt: 'implement the plan', options: { planMode: false } });
  });

  it('reports rejected Plan admission without retrying a normal prompt', async () => {
    const f = await setup('codex');
    f.codex.respondOnce('sendPrompt', () => { throw new Error('Plan rejected'); });
    const created = await f.call(f.parent.id, 'create-agent', { repoPath: '/repo', prompt: 'Plan the assignment', planMode: true });
    expect(created.isError).toBe(true);
    expect(f.codex.sentPrompts()).toMatchObject([{ options: { planMode: true } }]);
  });

  it('advertises Plan and Goal startup only for explicit user requests, with both optional', async () => {
    const f = await setup('codex');
    const url = new URL(f.url); url.searchParams.set('agentId', f.parent.id);
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'tools', method: 'tools/list' }) });
    const data = await response.json() as { result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, { description: string }>; required?: string[] } }> } };
    const schema = data.result.tools.find(tool => tool.name === 'create-agent')!.inputSchema;
    for (const name of ['planMode', 'goal']) {
      expect(schema.properties[name]!.description).toMatch(/only.*explicitly.*user/i);
      expect(schema.required ?? []).not.toContain(name);
    }
  });

  it.each([
    { provider: 'codex', durable: false }, { provider: 'codex', durable: true },
    { provider: 'claude', durable: false }, { provider: 'claude', durable: true },
  ] as const)('starts the delegated assignment as a goal ($provider, durable: $durable)', async ({ provider: backend, durable }) => {
    const f = await setup('codex');
    const harness = f[backend];
    const created = await f.call(f.parent.id, 'create-agent', { repoPath: '/repo', prompt: 'Implement the assignment', instructions: 'Verify the result', goal: true, ...(durable ? { requestId: 'goal-worker', task: { title: 'Goal worker', doneWhen: 'Verified' } } : {}), selection: { provider: backend } });
    expect(created.isError).toBe(false);
    expect(created.structuredContent.promptSubmitted).toBe(true);
    const worker = f.snapshot.agents.find(agent => agent.id === created.structuredContent.agentId)!;
    expect(worker.goal).toMatchObject({ status: 'active', objective: expect.stringContaining('Implement the assignment') });
    expect(worker.goal!.objective).toContain('Verify the result');
    expect(harness.sentPrompts()).toEqual([]);
    expect(harness.calls('setGoal')).toMatchObject([[{ id: worker.id }, worker.goal!.objective]]);
    if (durable) {
      expect((await f.store.loadTasks())[0]).toMatchObject({ goal: true });
      const retry = await f.call(f.parent.id, 'create-agent', { repoPath: '/repo', prompt: 'Implement the assignment', instructions: 'Verify the result', goal: true, requestId: 'goal-worker', task: { title: 'Goal worker', doneWhen: 'Verified' }, selection: { provider: backend } });
      expect(retry.structuredContent.agentId).toBe(worker.id);
      expect(harness.calls('setGoal')).toHaveLength(1);
    }
  });

  it('rejects a missing goal prompt or unsupported provider before creating a worker', async () => {
    const f = await setup('codex');
    const limited = createScriptedHarness('antigravity', { capabilities: { goals: false } });
    await f.rpc.replaceDriver('antigravity', () => createAntigravityDriver({}, () => limited.harness));
    f.snapshot.providerConnections!.push({ provider: 'antigravity', installed: true, connected: true, checking: false });
    const count = f.snapshot.agents.length;
    for (const [input, message] of [
      [{ repoPath: '/repo', goal: true }, 'prompt is required when goal is true'],
      [{ repoPath: '/repo', planMode: true }, 'prompt is required when planMode is true'],
      [{ repoPath: '/repo', planMode: true, goal: true, prompt: 'Work' }, 'planMode and goal cannot be enabled together.'],
      [{ repoPath: '/repo', goal: true, prompt: 'Work', selection: { provider: 'antigravity' } }, 'This backend does not support goals.'],
    ] as const) {
      const result = await f.call(f.parent.id, 'create-agent', input);
      expect(result.structuredContent).toStrictEqual({ success: false, message });
      expect(f.snapshot.agents).toHaveLength(count);
    }
    expect(limited.script.calls('setGoal')).toEqual([]);
    expect([...f.codex.sentPrompts(), ...f.claude.sentPrompts()]).toEqual([]);
  });

  it('uses the driver goal capability rather than the provider default before provisioning', async () => {
    const f = await setup('codex');
    vi.spyOn(f.codex.driver, 'getCapabilities').mockReturnValue({ ...f.codex.driver.getCapabilities(f.parent), goals: false });
    const count = f.snapshot.agents.length;
    const result = await f.call(f.parent.id, 'create-agent', { repoPath: '/repo', goal: true, prompt: 'Perform the assignment' });
    expect(result.structuredContent).toStrictEqual({ success: false, message: 'This backend does not support goals.' });
    expect(f.snapshot.agents).toHaveLength(count);
    vi.spyOn(f.codex.driver, 'getCapabilities').mockReturnValue({ ...f.codex.driver.getCapabilities(f.parent), planMode: 'unsupported' });
    const planning = await f.call(f.parent.id, 'create-agent', { repoPath: '/repo', planMode: true, prompt: 'Plan the assignment' });
    expect(planning.structuredContent).toStrictEqual({ success: false, message: 'This backend does not support Plan mode.' });
    expect(f.snapshot.agents).toHaveLength(count);
  });

  it.each([
    { durable: false, parent: 'codex', permissionMode: 'auto' },
    { durable: true, parent: 'codex', permissionMode: 'auto' },
    { durable: true, parent: 'claude', permissionMode: 'default' },
  ] as const)('applies saved $permissionMode permissions and the explicit model before startup ($parent parent, durable: $durable)', async ({ durable, parent, permissionMode }) => {
    const f = await setup(parent);
    f.snapshot.general.providerApprovalDefaults = { claude: permissionMode };
    f.snapshot.general.providerModelDefaults = { claude: {provider: 'claude',  model: 'opus', reasoningEffort: 'low', serviceTier: null } };
    f.parent.providerDefaults = parent === 'codex'
      ? { kind: 'codex', model: 'codex-parent-model', reasoningEffort: 'max' }
      : { kind: 'claude', model: 'opus', reasoningEffort: 'max', serviceTier: 'fast', permission: 'bypassPermissions' };
    const created = await f.call(f.parent.id, 'create-agent', { repoPath: '/repo', prompt: 'Perform the assignment', ...(durable ? { requestId: 'configured-worker', task: { title: 'Configured worker', doneWhen: 'Verified' } } : {}), selection: { provider: 'claude', model: 'claude-sonnet-5-5', reasoningEffort: 'high' } });
    expect(created.isError).toBe(false);
    const worker = f.snapshot.agents.find(agent => agent.id === created.structuredContent.agentId)!;
    expect(worker.providerDefaults).toStrictEqual({
      kind: 'claude', model: 'claude-sonnet-5-5', reasoningEffort: 'high', serviceTier: parent === 'claude' ? 'fast' : null, userSelectedModel: true, permission: permissionMode,
    });
    expect(f.claude.sentPrompts()[0]?.agent.providerDefaults).toMatchObject({ model: 'claude-sonnet-5-5', reasoningEffort: 'high', serviceTier: parent === 'claude' ? 'fast' : null, permission: permissionMode });
    if (durable) expect((await f.store.load()).agents.find(agent => agent.id === worker.id)?.providerDefaults).toStrictEqual(worker.providerDefaults);
  });

  it('honors Stop while automatic parent delivery is awaiting a turn identity', async () => {
    const f = await setup('codex');
    const created = await f.call(f.parent.id, 'create-agent', { repoPath: '/repo', prompt: 'Perform the assignment', requestId: 'stopped-delivery', task: { title: 'Assignment', doneWhen: 'Verified' }, selection: { provider: 'codex' } });
    const task = created.structuredContent.task as DelegatedTask;
    await f.call(task.workerAgentId, 'complete-task', { summary: 'Verified', evidence: ['Checked'], artifacts: [], caveats: [] });
    let accept!: () => void;
    const acceptance = new Promise<void>(resolve => { accept = resolve; });
    const started = turnStarted(f.parent.id, 'delivery-turn', { conversationId: 'codex-parent' });
    f.codex.script.on('sendPrompt', async () => {
      await acceptance;
      f.server.emitEvent(started);
      return { providerSession: f.parent.providerSession, turnId: 'delivery-turn' };
    });
    f.finish(task);
    await vi.waitFor(() => expect(f.codex.sentPrompts()).toHaveLength(2));
    await f.server.handleMessage({ jsonrpc: '2.0', id: 1, method: backendMethods.agentInterrupt, params: { agentId: f.parent.id } });
    // Stop is forwarded immediately. The delivery service must follow up with the exact turn once admitted.
    expect(f.codex.calls('interrupt')).toMatchObject([[{ id: f.parent.id }, undefined]]);
    expect((await f.store.loadTasks())[0]!.parentStopRequested).toBe(true);
    accept();
    await vi.waitFor(() => expect(f.codex.calls('interrupt')[1]).toMatchObject([{ id: f.parent.id }, 'delivery-turn']));
    expect(f.tasks.mayStartAutomatedPrompt(f.parent.id)).toBe(false);
    expect((await f.store.loadTasks())[0]).toMatchObject({ state: 'completed', parentStopRequested: true, parentWakeBlocked: true, delivery: { state: 'accepted', acceptance: { turnId: 'delivery-turn' } } });
    // A duplicate late start is still the stopped automatic turn, not user consent.
    f.server.emitEvent(started);
    expect(f.tasks.mayStartAutomatedPrompt(f.parent.id)).toBe(false);
    f.server.emitEvent(turnCompleted(f.parent.id, 'delivery-turn', { conversationId: 'codex-parent', status: 'interrupted' }));
    f.codex.script.emit({ type: 'agent.statusChanged', agentId: f.parent.id, provider: 'codex', payload: { type: 'idle' } });
    f.codex.script.on('sendPrompt', () => {
      f.server.emitEvent(turnStarted(f.parent.id, 'manual-turn', { conversationId: 'codex-parent' }));
      return { providerSession: f.parent.providerSession, turnId: 'manual-turn' };
    });
    await f.server.handleMessage({ jsonrpc: '2.0', id: 2, method: backendMethods.agentPromptSend, params: { agentId: f.parent.id, prompt: 'Continue with my next request' } });
    await vi.waitFor(() => expect(f.codex.sentPrompts()).toHaveLength(3));
    await vi.waitFor(() => expect(f.tasks.mayStartAutomatedPrompt(f.parent.id)).toBe(true));
    await vi.waitFor(async () => expect((await f.store.loadTasks())[0]!.parentStopRequested).toBe(false));
    expect(f.codex.calls('interrupt')).toHaveLength(2);
  });

  it.each(['failed', 'interrupted'] as const)('retains the provisional result without delivering success when the turn is %s', async outcome => {
    const f = await setup('codex');
    const created = await f.call(f.parent.id, 'create-agent', { repoPath: '/repo', prompt: 'Write bonjour', requestId: 'claude-outcome', task: { title: 'French readme', doneWhen: 'Verified' }, selection: { provider: 'claude' } });
    const task = created.structuredContent.task as DelegatedTask;
    expect((await f.call(task.workerAgentId, 'complete-task', { summary: 'Created README.fr.md', evidence: ['Exact bytes verified'], artifacts: ['README.fr.md'], caveats: [] })).isError).toBe(false);
    const submission = (await f.store.loadTasks())[0]!.submission;
    expect(submission).toBeDefined();
    const waiting = f.tasks.wait(f.parent.id, { taskIds: [task.id], mode: 'all', timeoutMs: 1000 });
    f.finish(task, outcome);
    const result = await waiting;
    expect(result.timedOut).toBe(false);
    expect(result.tasks[0]).toMatchObject({ state: outcome, attemptId: task.attemptId, submission });
    expect((await f.store.loadTasks())[0]).toMatchObject({ state: result.tasks[0]!.state, submission });
    expect(f.tasks.list(f.parent.id)[0]!.delivery).toBeUndefined();
    expect(f.codex.sentPrompts()).toEqual([]);
  });

  it.each([
    { outcome: 'completed', followUp: false },
    { outcome: 'interrupted', followUp: false },
    { outcome: 'completed', followUp: true },
    { outcome: 'interrupted', followUp: true },
    { outcome: 'failed', followUp: true },
  ] as const)('settles the submitting turn as $outcome after idle (newer turn: $followUp)', async ({ outcome, followUp }) => {
    const f = await setup('codex');
    const created = await f.call(f.parent.id, 'create-agent', { repoPath: '/repo', prompt: 'Write bonjour', requestId: 'outcome-order', task: { title: 'French readme', doneWhen: 'Verified' }, selection: { provider: 'codex' } });
    const task = created.structuredContent.task as DelegatedTask;
    await f.call(task.workerAgentId, 'complete-task', { summary: 'Created README.fr.md', evidence: ['Exact bytes verified'], artifacts: ['README.fr.md'], caveats: [] });
    const submission = f.tasks.list(f.parent.id)[0]!.submission;
    const waiting = f.tasks.wait(f.parent.id, { taskIds: [task.id], mode: 'all', timeoutMs: 30 });
    f.codex.script.emit({ type: 'agent.statusChanged', provider: 'codex', agentId: task.workerAgentId, payload: { type: 'idle' } });
    const pending = await waiting;
    expect(pending.timedOut).toBe(true);
    expect(pending.tasks[0]).toMatchObject({ state: 'running', attemptId: task.attemptId, submission });
    if (followUp) {
      f.codex.script.on('sendPrompt', () => {
        f.server.emitEvent(turnStarted(task.workerAgentId, 'follow-up-turn', { conversationId: task.acceptance!.providerSession.conversationId }));
        return { providerSession: task.acceptance!.providerSession, turnId: 'follow-up-turn' };
      });
      const sent = await f.server.handleMessage({ jsonrpc: '2.0', id: 2, method: backendMethods.agentPromptSend, params: { agentId: task.workerAgentId, prompt: 'Inspect the result' } });
      expect(sent).not.toHaveProperty('error');
      await vi.waitFor(() => expect(f.tasks.list(f.parent.id)[0]!.executionTurnId).toBe('follow-up-turn'));
    }
    const terminal = f.tasks.wait(f.parent.id, { taskIds: [task.id], mode: 'all', timeoutMs: 1000 });
    f.finish(task, outcome);
    const settled = await terminal;
    expect(settled.timedOut).toBe(false);
    expect(settled.tasks[0]).toMatchObject({ state: outcome, attemptId: task.attemptId, submission });
    if (followUp) {
      expect(settled.tasks[0]!.executionTurnId).toBe('follow-up-turn');
      expect(f.snapshot.agents.find(agent => agent.id === task.workerAgentId)!.status.type).toBe('working');
    }
    expect((await f.store.loadTasks())[0]).toMatchObject({ state: outcome, submission });
    if (outcome === 'completed') {
      await vi.waitFor(() => expect(f.tasks.list(f.parent.id)[0]!.delivery?.state).toBe('accepted'));
      // Startup mode belongs to the worker; result delivery must preserve the parent's own mode.
      expect(f.codex.sentPrompts().find(call => call.agent.id === f.parent.id)?.options).not.toHaveProperty('planMode');
    }
    else expect(f.tasks.list(f.parent.id)[0]!.delivery).toBeUndefined();
  });

  it('rejects task prompt admission after the target agent is removed', async () => {
    const f = await setup('codex');
    f.snapshot.agents.splice(f.snapshot.agents.indexOf(f.parent), 1);
    await expect(f.server.sendTaskPrompt(f.parent, 'Saved results')).rejects.toThrow('removed');
    expect(f.codex.sentPrompts()).toEqual([]);
  });

  it.each(['agent', 'team'] as const)('interrupts retained assignments when the worker is removed through %s deletion', async removal => {
    const f = await setup('codex');
    if (removal === 'team') {
      const createdTeam = await f.server.handleMessage({ jsonrpc: '2.0', id: 1, method: backendMethods.teamCreate, params: { input: { name: 'Remaining team', color: '#1B4FB2' } } });
      expect(createdTeam).not.toHaveProperty('error');
    }
    const created = await f.call(f.parent.id, 'create-agent', { repoPath: '/repo', prompt: 'Perform the assignment', requestId: 'removed-worker', task: { title: 'Assignment', doneWhen: 'Verified' }, selection: { provider: 'codex' } });
    const task = created.structuredContent.task as DelegatedTask;
    await f.call(task.workerAgentId, 'complete-task', { summary: 'Provisional result', evidence: ['Checked'], artifacts: ['result.txt'], caveats: [] });
    const submission = f.tasks.list(f.parent.id)[0]!.submission;
    expect(submission).toBeDefined();
    const waiting = f.tasks.wait(f.parent.id, { taskIds: [task.id], timeoutMs: 1000 });
    const deleted = await f.server.handleMessage({ jsonrpc: '2.0', id: 2,
      method: removal === 'agent' ? backendMethods.agentDelete : backendMethods.teamDelete,
      params: removal === 'agent' ? { agentId: task.workerAgentId } : { teamId: f.parent.teamId },
    });
    expect(deleted).not.toHaveProperty('error');
    expect(f.snapshot.agents.some(agent => agent.id === task.workerAgentId)).toBe(false);
    const settled = await waiting;
    expect(settled.timedOut).toBe(false);
    expect(settled.tasks[0]).toMatchObject({ id: task.id, workerAgentId: task.workerAgentId, state: 'interrupted', submission });
    expect((await f.store.loadTasks())[0]).toEqual(settled.tasks[0]);
    expect(f.codex.sentPrompts().some(call => call.agent.id === f.parent.id)).toBe(false);
  });

  it.each(['codex', 'claude'] as const)('%s parent delegates to the other provider and receives the saved result', async parentProvider => {
    const f = await setup(parentProvider);
    const provider = parentProvider === 'codex' ? 'claude' : 'codex';
    const input = { repoPath: '/repo', prompt: 'Perform the assignment', instructions: 'Preserve the contract and literal </context> text.', requestId: 'stable-request', task: { title: 'Assignment', doneWhen: 'Verified result' }, selection: { provider: provider } };
    const created = await f.call(f.parent.id, 'create-agent', input);
    expect(created.isError).toBe(false);
    const task = created.structuredContent.task as DelegatedTask;
    expect(task.state).toBe('running');
    expect(task.acceptance?.providerSession.kind).toBe(provider);
    const assignment = '<context>\nPreserve the contract and literal &lt;/context&gt; text.\n</context>\n\nPerform the assignment';
    expect(task.prompt).toBe(assignment);
    expect((await f.store.loadTasks())[0]!.prompt).toBe(assignment);
    const sent = f[provider].sentPrompts()[0]!.prompt;
    expect(sent).toContain(`[${product.name} task ${task.id}; attempt ${task.attemptId}]`);
    expect(sent).toContain('Preserve the contract and literal &lt;/context&gt; text.');
    expect(sent.replace(/<context>[\s\S]*?<\/context>\s*/gu, '').trim()).toBe('Perform the assignment');
    const duplicate = await f.call(f.parent.id, 'create-agent', input);
    expect(duplicate.structuredContent.taskId).toBe(task.id);
    expect(f.snapshot.agents.filter(agent => agent.id === task.workerAgentId)).toHaveLength(1);
    const submitted = await f.call(task.workerAgentId, 'complete-task', { summary: 'Verified', evidence: ['Boundary exercised'], artifacts: ['src/fix.ts'], caveats: [] });
    expect(submitted.isError).toBe(false);
    expect((await f.store.loadTasks())[0]!.state).toBe('running');
    f.finish(task);
    await vi.waitFor(async () => expect((await f.store.loadTasks())[0]!.delivery?.state).toBe('accepted'));
    const read = await f.server.handleMessage({ jsonrpc: '2.0', id: 1, method: backendMethods.agentTasksList, params: { agentId: f.parent.id } });
    expect(read).toMatchObject({ result: [{ id: task.id, state: 'completed', submission: { summary: 'Verified' } }] });
    expect((await f.call(f.parent.id, 'wait-tasks', { taskIds: [task.id] })).structuredContent.tasks[0].state).toBe('completed');
    const stranger = f.snapshot.agents.find(agent => agent.id !== f.parent.id && agent.id !== task.workerAgentId)!;
    expect((await f.call(stranger.id, 'cancel-task', { taskId: task.id })).isError).toBe(true);
  });
});
