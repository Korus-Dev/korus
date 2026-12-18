import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createInitialSnapshot } from '@workspace/core/snapshot';
import { scriptedDriver } from '../../__tests__/support/scripted-driver';
import { ProviderDriverRpc } from '../../driver-rpc';
import { AppStateStore } from '../../persistence/store';
import { AppBackendServer } from '../../server';
import { WorktreeManager } from '../../worktrees/worktree-manager';
import { DurableTaskService } from '../../agents/durable-task-service';
import { AppMcpService } from '../service';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function harness() {
  const home = await mkdtemp(path.join(os.tmpdir(), 'create-quick-chat-'));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const snapshot = createInitialSnapshot();
  snapshot.providerConnections = [{ provider: 'codex', installed: true, connected: true, checking: false }];
  const parent = snapshot.agents[0]!;
  // The caller lives outside the default workspace, so the Quick Chat must follow it rather than the active one.
  const defaultTeam = snapshot.teams[0]!;
  defaultTeam.agentIds = defaultTeam.agentIds.filter(id => id !== parent.id);
  snapshot.teams.push({ ...defaultTeam, id: 'caller-team', agentIds: [parent.id] });
  parent.teamId = 'caller-team';
  const store = new AppStateStore(path.join(home, 'state'));
  const tasks = new DurableTaskService({ tasks: [], save: data => store.saveTasks(data),
    agent: id => snapshot.agents.find(agent => agent.id === id), send: vi.fn(), interrupt: vi.fn(), onError: error => { throw error; } });
  cleanup.push(async () => { tasks.close(); await tasks.flush(); });
  const codex = scriptedDriver('codex');
  const rpc = new ProviderDriverRpc(new Map([['codex', codex.driver]]));
  const mcp = new AppMcpService({ snapshot, worktreeManager: new WorktreeManager({ getInitializationMode: () => 'off' }) });
  const url = await mcp.start();
  cleanup.push(() => mcp.stop());
  const server = new AppBackendServer({ version: 'test', snapshot, tasks, driverRpc: rpc, saveSnapshot: value => store.save(value),
    onBackendEventApplied: event => mcp.handleBackendEvent(event) });
  mcp.setEventSink(event => server.emitEvent(event));
  mcp.setDriverRpc(rpc);
  cleanup.push(async () => { await server.close(); await store.save(snapshot); });
  const call = async (args: Record<string, unknown>) => {
    const response = await fetch(`${url}?agentId=${parent.id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create-agent', arguments: args } }),
    });
    return (await response.json() as { result: CallToolResult }).result;
  };
  return { home, snapshot, parent, codex, call };
}

it('creates a Quick Chat in the caller workspace when a target has no repository', async () => {
  const f = await harness();
  const result = await f.call({ selection: { model: 'gpt-quick' }, targets: [{ name: 'Research', prompt: 'Compare the two approaches.' }] });

  expect(result.structuredContent).toMatchObject({ success: true, results: [{ success: true, agentId: expect.any(String), promptSubmitted: true }] });
  const [created] = result.structuredContent!.results as Array<{ agentId: string }>;
  const chat = f.snapshot.agents.find(agent => agent.id === created!.agentId)!;
  expect(chat).toMatchObject({ sessionKind: 'quickChat', folder: null, name: 'Research', teamId: 'caller-team', delegatedByAgentId: f.parent.id, provider: 'codex' });
  expect(chat.providerDefaults).toMatchObject({ model: 'gpt-quick' });
  expect(f.snapshot.teams.find(team => team.id === 'caller-team')!.agentIds).toContain(chat.id);
  expect(f.snapshot.activeAgentId).not.toBe(chat.id);
  expect(f.codex.sentPrompts()).toEqual([expect.objectContaining({ agent: expect.objectContaining({ id: chat.id }), prompt: expect.stringContaining('Compare the two approaches.') })]);
});

it('creates an idle Quick Chat without a prompt', async () => {
  const f = await harness();
  const result = await f.call({ targets: [{}] });

  expect(result.structuredContent).toMatchObject({ success: true, results: [{ success: true, promptSubmitted: false }] });
  const [created] = result.structuredContent!.results as Array<{ agentId: string }>;
  expect(f.snapshot.agents.find(agent => agent.id === created!.agentId)).toMatchObject({ sessionKind: 'quickChat', folder: null });
  expect(f.codex.sentPrompts()).toEqual([]);
});

it.each([
  ['a worktree', { createWorktree: true, branchName: 'work', targets: [{ prompt: 'Work.' }] }],
  ['a remote host', { targets: [{ remoteConnectionId: 'remote', prompt: 'Work.' }] }],
  ['a destination path', { targets: [{ destinationPath: '/tmp/elsewhere', prompt: 'Work.' }] }],
  ['a saved task', { targets: [{ requestId: 'request', task: { title: 'Work', doneWhen: 'Done' }, prompt: 'Work.' }] }],
])('rejects a Quick Chat target that asks for %s', async (_label, args) => {
  const f = await harness();
  const before = f.snapshot.agents.length;
  const result = await f.call(args);

  expect(result.structuredContent).toMatchObject({ success: false, results: [{ success: false, message: expect.stringContaining('repoPath') }] });
  expect(f.snapshot.agents).toHaveLength(before);
});

it('still creates a repository agent and a Quick Chat side by side', async () => {
  const f = await harness();
  const result = await f.call({ targets: [{ repoPath: f.home }, {}] });

  expect(result.structuredContent).toMatchObject({ success: true, results: [{ success: true, repoPath: f.home }, { success: true }] });
  const ids = (result.structuredContent!.results as Array<{ agentId: string }>).map(entry => entry.agentId);
  const [agent, chat] = ids.map(id => f.snapshot.agents.find(candidate => candidate.id === id)!);
  expect(agent).toMatchObject({ folder: f.home, teamId: 'caller-team' });
  expect(agent!.sessionKind).not.toBe('quickChat');
  expect(chat).toMatchObject({ sessionKind: 'quickChat', folder: null, teamId: 'caller-team' });
});
