import { describe, expect, it, vi } from 'vitest';
import { createAgentInSnapshot, createQuickChatInSnapshot } from '@workspace/core/agent-manager';
import { companionSessionId } from '@workspace/core/companion-protocol';
import { persistedStateFromSnapshot, snapshotFromPersistedState } from '../state-persistence';
import type { Agent } from '@workspace/core/contracts';
import { conversationRefFromAgent } from '@workspace/core/conversation-ref';
import { backendMethods } from '@workspace/core/backend-protocol/methods';
import { AppBackendServer } from '../server';
import { ProviderDriverRpc } from '../driver-rpc';
import { turnStarted } from './support/conversation-activity';
import { scriptedDriver } from './support/scripted-driver';
import {
  createTestSnapshot,
  createThreadGoal,
} from './server-test-fixtures';

describe('AppBackendServer', () => {
  it.each(['accept', 'revise', 'saved revision', 'cancel'] as const)('delivers %s to a request-backed plan without submitting a prompt', async choice => {
    const resolution = choice === 'saved revision' ? 'revise' : choice;
    const snapshot = createTestSnapshot();
    const agent: Agent = { id: 'plan-agent', teamId: 'team-test', name: 'Plan', folder: '/synthetic', provider: 'claude', providerSession: { kind: 'claude', conversationId: 'session', transport: 'stdio' }, status: { type: 'idle' }, createdAt: 'created', updatedAt: 'updated' };
    snapshot.agents = [agent]; snapshot.teams[0]!.agentIds = [agent.id];
    snapshot.providerConnections = [{ provider: 'claude', installed: true, connected: true, checking: false }];
    const { driver, script, admit } = scriptedDriver('claude');
    await admit(agent);
    const identity = { provider: 'claude' as const, agentId: agent.id, conversationId: 'session', turnId: 'turn' };
    const proposal = (id: string) => {
      script.emit({ ...identity, type: 'agentRequest.created', payload: { request: { id, conversationId: 'session', turnId: 'turn', kind: 'toolConfirmation', confirmation: { toolName: 'native_plan', integrationId: 'fixture', integrationName: 'Fixture', summary: 'Review plan', argumentsPreview: '# Plan' } } } });
      script.emit({ ...identity, type: 'plan.readyForReview', payload: { markdown: '# Plan', itemId: id, requestId: id } });
    };
    script.on('respondToAgentRequest', async (response: { id: string; outcome: unknown }) => {
      script.emit({ ...identity, type: 'agentRequest.resolved', payload: { id: response.id, outcome: response.outcome } } as never);
      if (resolution === 'revise') proposal('revised-request');
    });
    const respondToAgentRequest = vi.spyOn(driver, 'respondToAgentRequest');
    const sendPrompt = vi.spyOn(driver, 'sendPrompt');
    const server = new AppBackendServer({ version: 'test', snapshot, driverRpc: new ProviderDriverRpc(new Map([['claude', driver]])) });
    try {
      proposal('native-request');
      const reviewId = agent.planReview!.id;
      if (choice === 'saved revision') {
        const draft = { comments: [{ id: 'comment', sectionId: 'section', quote: 'Plan', body: 'Keep the original file.' }],
          choices: [{ id: 'choice', quote: 'Storage', selected: ['Synced'], confirmed: true }] };
        await server.handleMessage({ jsonrpc: '2.0', id: 'save', method: backendMethods.agentPlanReviewRespond, params: {
          agentId: agent.id, response: { reviewId, resolution: 'save', draftVersion: 0, draft },
        } });
        expect(respondToAgentRequest).not.toHaveBeenCalled();
      }
      const response = { reviewId, resolution, ...(choice === 'saved revision' ? { draftVersion: 1 } : choice === 'revise' ? { feedback: 'Keep the original file.' } : {}) };
      const call = () => server.handleMessage({ jsonrpc: '2.0', id: 'respond', method: backendMethods.agentPlanReviewRespond, params: { agentId: agent.id, response } });
      await call();
      const feedback = choice === 'saved revision' ? expect.stringMatching(/(?=.*Keep the original file\.)(?=.*Synced)/s) : 'Keep the original file.';
      const outcome = resolution === 'cancel' ? { kind: 'cancelled' }
        : { kind: 'decision', decision: resolution === 'accept' ? 'allow' : 'deny', ...(resolution === 'revise' ? { feedback } : {}) };
      expect(respondToAgentRequest).toHaveBeenCalledExactlyOnceWith({ agentId: agent.id, id: 'native-request', outcome });
      expect(sendPrompt).not.toHaveBeenCalled();
      if (resolution === 'revise') {
        expect(agent.planReview).toMatchObject({ requestId: 'revised-request', status: 'pending' });
        await expect(call()).rejects.toThrow('no longer');
      } else { expect(agent.planReview?.status).toBe(resolution); await call(); }
      expect(respondToAgentRequest).toHaveBeenCalledTimes(1);
    } finally { await server.close(); }
  });

  it('reconciles unowned Codex conversations once before serving snapshots', async () => {
    const snapshot = createTestSnapshot();
    const { driver } = scriptedDriver('codex');
    const reconcileConversations = vi.spyOn(driver, 'reconcileConversations');
    const server = new AppBackendServer({
      version: 'test-version', snapshot,
      driverRpc: new ProviderDriverRpc(new Map([['codex', driver]])),
    });

    await server.initialize();
    await server.handleMessage({ jsonrpc: '2.0', id: 'snapshot-1', method: 'snapshot/get' });
    await server.handleMessage({ jsonrpc: '2.0', id: 'snapshot-2', method: 'snapshot/get' });

    expect(reconcileConversations).toHaveBeenCalledOnce();
    expect(reconcileConversations).toHaveBeenCalledWith(snapshot.agents.filter((agent) => agent.provider === 'codex'));
    await server.close();
  });

  it('keeps the current session attached when restart archiving fails', async () => {
    const snapshot = createTestSnapshot();
    snapshot.teams[0]!.agentIds = ['agent-dina'];
    snapshot.agents = [{
      id: 'agent-dina', teamId: 'team-test', name: 'Dina', folder: '/repo', provider: 'codex',
      providerSession: { kind: 'codex', conversationId: 'thread-current' }, status: { type: 'idle' },
      createdAt: '2026-06-13T00:00:00.000Z', updatedAt: '2026-06-13T00:00:00.000Z',
    }];
    const { driver, script } = scriptedDriver('codex', { capabilities: { conversationArchive: true } });
    script.on('archiveAgentConversation', () => { throw new Error('Archive failed'); });
    const releaseConversation = vi.spyOn(driver, 'releaseConversation');
    const saveSnapshot = vi.fn();
    const server = new AppBackendServer({
      version: 'test-version', snapshot, saveSnapshot,
      driverRpc: new ProviderDriverRpc(new Map([['codex', driver]])),
    });

    await expect(server.handleMessage({
      jsonrpc: '2.0', id: 'restart-agent', method: 'agent/conversation/reset', params: { agentId: 'agent-dina' },
    })).rejects.toThrow('Archive failed');

    expect(snapshot.agents[0]?.providerSession).toStrictEqual({ kind: 'codex', conversationId: 'thread-current' });
    expect(releaseConversation).not.toHaveBeenCalled();
    expect(saveSnapshot).not.toHaveBeenCalled();
    await server.close();
  });

  it.each(['codex', 'cursor', 'antigravity'] as const)('restores the previous %s session when persisting a switch fails', async provider => {
    const snapshot = createTestSnapshot();
    const oldSession = provider === 'codex' ? { kind: provider, conversationId: 'thread-old' } : { kind: provider, conversationId: 'session-old' };
    const newSession = provider === 'codex' ? { kind: provider, conversationId: 'thread-new' } : { kind: provider, conversationId: 'session-new' };
    const oldRef = provider === 'codex' ? { provider: provider, conversationId: 'thread-old' } : { provider: provider, folder: '/repo', conversationId: 'session-old' };
    const newRef = provider === 'codex' ? { provider: provider, conversationId: 'thread-new' } : { provider: provider, folder: '/repo', conversationId: 'session-new' };
    const storageState = provider === 'codex' ? 'archived' : 'active';
    snapshot.teams[0]!.agentIds = ['agent-dina'];
    snapshot.agents = [{
      id: 'agent-dina', teamId: 'team-test', name: 'Dina', folder: '/repo', provider: provider,
      providerSession: oldSession, status: { type: 'idle' },
      createdAt: '2026-06-13T00:00:00.000Z', updatedAt: '2026-06-13T00:00:00.000Z',
    }];
    const { driver, respondOnce } = scriptedDriver(provider);
    respondOnce('resumeConversation', () => ({ providerSession: newSession }));
    respondOnce('resumeConversation', () => ({ providerSession: oldSession }));
    const resumeConversation = vi.spyOn(driver, 'resumeConversation');
    const server = new AppBackendServer({
      version: 'test-version', snapshot, saveSnapshot: vi.fn().mockRejectedValue(new Error('Disk full')),
      driverRpc: new ProviderDriverRpc(new Map([[provider, driver]])),
    });

    expect(conversationRefFromAgent(snapshot.agents[0]!)).toStrictEqual(oldRef);
    await expect(server.handleMessage({
      jsonrpc: '2.0', id: 'resume-agent', method: 'agent/conversation/resume',
      params: {
        agentId: 'agent-dina',
        target: { ref: newRef, storageState },
      },
    })).rejects.toThrow('Disk full');

    expect(snapshot.agents[0]?.providerSession).toStrictEqual(oldSession);
    expect(resumeConversation).toHaveBeenNthCalledWith(2, expect.objectContaining({
      providerSession: newSession,
    }), {
      ref: oldRef,
      storageState,
    });
    await server.close();
  });

  it('owns agent restart and conversation resume mutations', async () => {
    const snapshot = createTestSnapshot();
    snapshot.teams[0]!.agentIds = ['agent-dina'];
    snapshot.agents = [{
      id: 'agent-dina',
      teamId: 'team-test',
      name: 'Dina',
      folder: '/Users/nbonamy/src/agent-workspace',
      provider: 'codex',
      providerSession: { kind: 'codex', conversationId: 'thread-old' },
      status: { type: 'idle' },
      createdAt: '2026-06-13T00:00:00.000Z',
      updatedAt: '2026-06-13T00:00:00.000Z',
    }];
    const { driver, script } = scriptedDriver('codex', { capabilities: { conversationArchive: true } });
    script.on('resumeConversation', () => ({ providerSession: { kind: 'codex', conversationId: 'thread-new' } }));
    script.on('executeScopedPrompt', () => ({ text: 'Summary', session: { kind: 'codex', conversationId: 'thread-test' } }));
    script.on('sendPrompt', () => ({ providerSession: { kind: 'codex', conversationId: 'thread-compressed' } }));
    script.on('loadConversation', () => ({ kind: 'codex', conversationId: 'thread-test' }));
    const releaseConversation = vi.spyOn(driver, 'releaseConversation');
    const archivedAgents: unknown[] = [];
    const archiveAgent = driver.archiveAgentConversation!.bind(driver);
    driver.archiveAgentConversation = async agent => { archivedAgents.push(structuredClone(agent)); return archiveAgent(agent); };
    const resumeConversation = vi.spyOn(driver, 'resumeConversation');
    const startSeeded = vi.spyOn(driver, 'sendPrompt');
    const setConversationTitle = vi.spyOn(driver, 'setConversationTitle');
    const saveSnapshot = vi.fn().mockResolvedValue(undefined);
    const server = new AppBackendServer({
      version: 'test-version',
      pid: 123,
      snapshot,
      saveSnapshot,
      driverRpc: new ProviderDriverRpc(new Map([['codex', driver]])),
    });

    await expect(server.handleMessage({
      jsonrpc: '2.0',
      id: 'restart-agent',
      method: 'agent/conversation/reset',
      params: { agentId: 'agent-dina' },
    })).resolves.toMatchObject({
      result: {
        agents: [{ id: 'agent-dina' }],
      },
    });
    expect(snapshot.agents[0]?.providerSession).toBeUndefined();
    await expect(server.handleMessage({
      jsonrpc: '2.0',
      id: 'resume-agent',
      method: 'agent/conversation/resume',
      params: {
        agentId: 'agent-dina',
        target: {
          ref: { provider: 'codex', conversationId: 'thread-new' },
          storageState: 'archived',
        },
      },
    })).resolves.toMatchObject({
      result: {
        agents: [{ id: 'agent-dina', providerSession: { kind: 'codex', conversationId: 'thread-new' } }],
      },
    });
    await expect(server.handleMessage({
      jsonrpc: '2.0',
      id: 'compress-agent-session',
      method: 'agent/conversation/replaceWithSummary',
      params: { agentId: 'agent-dina' },
    })).resolves.toMatchObject({
      result: {
        agents: [{ id: 'agent-dina', providerSession: { kind: 'codex', conversationId: 'thread-compressed' } }],
      },
    });

    expect(releaseConversation).toHaveBeenCalledWith('agent-dina');
    expect(archivedAgents).toContainEqual(expect.objectContaining({
      providerSession: { kind: 'codex', conversationId: 'thread-old' },
    }));
    expect(resumeConversation).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-dina' }), {
      ref: { provider: 'codex', conversationId: 'thread-new' },
      storageState: 'archived',
    });
    expect(startSeeded).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-dina', providerSession: undefined }), expect.stringContaining('Summary'));
    expect(setConversationTitle).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: 'agent-dina' }),
      'Dina',
    );
    expect(setConversationTitle).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 'agent-dina' }),
      'Dina',
    );
    expect(saveSnapshot).toHaveBeenCalledTimes(3);
    await server.close();
  });

  it('rejects a stale resume confirmation and preserves intentional shared attachments', async () => {
    const snapshot = createTestSnapshot();
    const receiver: Agent = {
      id: 'agent-receiver', teamId: 'team-test', name: 'Receiver', folder: '/synthetic', provider: 'codex',
      providerSession: { kind: 'codex', conversationId: 'receiver-original' },
      status: { type: 'idle' }, createdAt: '2026-06-13T00:00:00.000Z', updatedAt: '2026-06-13T00:00:00.000Z',
    };
    const ref = { provider: 'codex', conversationId: 'shared' } as const;
    const owner: Agent = { ...receiver, id: 'agent-owner', name: 'Original owner',
      providerSession: { kind: 'codex', conversationId: ref.conversationId } };
    snapshot.agents = [receiver, owner];
    snapshot.teams[0]!.agentIds = [receiver.id, owner.id];
    const { driver, script } = scriptedDriver('codex');
    script.on('resumeConversation', () => ({ providerSession: owner.providerSession }));
    const resumeConversation = vi.spyOn(driver, 'resumeConversation');
    const setTitle = vi.spyOn(driver, 'setConversationTitle');
    const server = new AppBackendServer({ version: 'test', snapshot, driverRpc: new ProviderDriverRpc(new Map([['codex', driver]])) });
    const currentRef = conversationRefFromAgent(receiver);
    const resume = (previous: typeof currentRef, attachedAgentIds: string[]) => server.handleMessage({
      jsonrpc: '2.0', id: 'resume', method: backendMethods.agentConversationResume, params: {
        agentId: receiver.id,
        target: { ref, storageState: 'active', confirmation: { currentRef: previous, attachedAgentIds } },
      },
    });
    try {
      await expect(resume(null, [owner.id])).rejects.toThrow('changed');
      await expect(resume(currentRef, [])).rejects.toThrow('changed');
      expect(resumeConversation).not.toHaveBeenCalled();
      expect(setTitle).not.toHaveBeenCalled();
      expect(conversationRefFromAgent(receiver)).toEqual(currentRef);
      await expect(resume(currentRef, [owner.id])).resolves.toMatchObject({ result: expect.anything() });
      expect(resumeConversation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: receiver.id }), { ref, storageState: 'active' });
      expect(conversationRefFromAgent(snapshot.agents[0]!)).toEqual(ref);
      expect(conversationRefFromAgent(owner)).toEqual(ref);
      expect(setTitle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: receiver.id }), receiver.name);
    } finally {
      await server.close();
    }
  });

  it('forks a conversation into a selected agent directly below its source', async () => {
    const snapshot = createTestSnapshot();
    snapshot.teams[0]!.agentIds = ['agent-dina', 'agent-jesse'];
    snapshot.agents = [{
      id: 'agent-dina',
      teamId: 'team-test',
      name: 'Dina',
      folder: '/Users/nbonamy/src/agent-workspace',
      provider: 'codex',
      providerSession: { kind: 'codex', conversationId: 'thread-dina' },
      status: { type: 'idle' },
      createdAt: '2026-06-13T00:00:00.000Z',
      updatedAt: '2026-06-13T00:00:00.000Z',
    }, {
      id: 'agent-jesse',
      teamId: 'team-test',
      name: 'Jesse',
      folder: '/Users/nbonamy/src/agent-workspace',
      provider: 'codex',
      status: { type: 'idle' },
      createdAt: '2026-06-13T00:00:00.000Z',
      updatedAt: '2026-06-13T00:00:00.000Z',
    }];
    snapshot.clientPreferences = { desktop: { agentOrderByTeam: { 'team-test': ['agent-dina', 'agent-jesse'] } } };
    // The real driver with the fork result laid over it at the contract the server calls: the real driver never reports a forked conversation as already working.
    const { driver } = scriptedDriver('codex');
    const forkConversation = vi.fn().mockResolvedValue({
      providerSession: { kind: 'codex', conversationId: 'thread-forked' },
      activeTurnId: 'turn-forked',
    });
    Object.assign(driver, { forkConversation });
    const setConversationTitle = vi.spyOn(driver, 'setConversationTitle');
    const saveSnapshot = vi.fn().mockResolvedValue(undefined);
    const server = new AppBackendServer({
      version: 'test-version',
      pid: 123,
      snapshot,
      saveSnapshot,
      driverRpc: new ProviderDriverRpc(new Map([['codex', driver]])),
    });

    await expect(server.handleMessage({
      jsonrpc: '2.0',
      id: 'fork-agent',
      method: 'agent/fork',
      params: { agentId: 'agent-dina', turnId: 'turn-2' },
    })).resolves.toMatchObject({
      result: {
        activeAgentId: expect.stringContaining('agent-'),
        agents: [
          { id: 'agent-dina' },
          {
            name: 'Dina (fork)',
            providerSession: { kind: 'codex', conversationId: 'thread-forked' },
            status: { type: 'working' },
          },
          { id: 'agent-jesse' },
        ],
      },
    });

    const forkedAgentId = snapshot.agents[1]?.id;
    expect(snapshot.clientPreferences.desktop?.agentOrderByTeam?.['team-test']).toStrictEqual(['agent-dina', forkedAgentId, 'agent-jesse']);
    expect(forkConversation).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'agent-dina' }),
      expect.objectContaining({ name: 'Dina (fork)' }),
      'turn-2',
    );
    expect(setConversationTitle).toHaveBeenCalledWith(
      expect.objectContaining({ id: forkedAgentId, providerSession: { kind: 'codex', conversationId: 'thread-forked' } }),
      'Dina (fork)',
    );
    expect(snapshot.teams[0]?.agentIds).toStrictEqual(['agent-dina', forkedAgentId, 'agent-jesse']);
    expect(saveSnapshot).toHaveBeenCalledWith(snapshot);
    await server.close();
  });

  it('owns goal and approval preset session mutations', async () => {
    const snapshot = createTestSnapshot();
    snapshot.teams[0]!.agentIds = ['agent-dina'];
    snapshot.agents = [{
      id: 'agent-dina',
      teamId: 'team-test',
      name: 'Dina',
      folder: '/Users/nbonamy/src/agent-workspace',
      provider: 'codex',
      status: { type: 'idle' },
      createdAt: '2026-06-13T00:00:00.000Z',
      updatedAt: '2026-06-13T00:00:00.000Z',
    }];
    const goal = createThreadGoal('thread-goal', 'Ship the goal shelf');
    const { driver, script } = scriptedDriver('codex');
    script.on('setGoal', () => ({
      providerSession: { kind: 'codex', conversationId: 'thread-goal' },
      goal,
    }));
    script.on('clearGoal', () => ({
      providerSession: { kind: 'codex', conversationId: 'thread-goal' },
      cleared: true,
    }));
    for (const operation of ['setPermissionMode', 'setApprovalPreset'] as const) script.on(operation, () => ({
      providerSession: { kind: 'codex', conversationId: 'thread-approval' },
      providerDefaults: { kind: 'codex', permission: 'approve-for-me' },
    }));
    const setConversationTitle = vi.spyOn(driver, 'setConversationTitle');
    const setGoal = vi.spyOn(driver, 'setGoal');
    const clearGoal = vi.spyOn(driver, 'clearGoal');
    const setPermissionMode = vi.spyOn(driver, 'setPermissionMode');
    const events: unknown[] = [];
    const saveSnapshot = vi.fn().mockResolvedValue(undefined);
    const server = new AppBackendServer({
      version: 'test-version',
      pid: 123,
      snapshot,
      saveSnapshot,
      onEvent: (event) => events.push(event),
      driverRpc: new ProviderDriverRpc(new Map([['codex', driver]])),
    });

    await expect(server.handleMessage({
      jsonrpc: '2.0',
      id: 'set-goal',
      method: 'agent/goal/update',
      params: { agentId: 'agent-dina', objective: ' Ship the goal shelf ' },
    })).resolves.toMatchObject({
      result: {
        agents: [{ id: 'agent-dina', providerSession: { kind: 'codex', conversationId: 'thread-goal' }, goal }],
      },
    });
    await expect(server.handleMessage({
      jsonrpc: '2.0',
      id: 'clear-goal',
      method: 'agent/goal/clear',
      params: { agentId: 'agent-dina' },
    })).resolves.toMatchObject({
      result: {
        agents: [{ id: 'agent-dina', providerSession: { kind: 'codex', conversationId: 'thread-goal' } }],
      },
    });
    expect(snapshot.agents[0]?.goal).toBeUndefined();
    await expect(server.handleMessage({
      jsonrpc: '2.0',
      id: 'set-preset',
      method: 'agent/permissionMode/update',
      params: { agentId: 'agent-dina', mode: 'approve-for-me' },
    })).resolves.toMatchObject({
      result: {
        agents: [{
          id: 'agent-dina',
          providerSession: { kind: 'codex', conversationId: 'thread-approval' },
          providerDefaults: { kind: 'codex', permission: 'approve-for-me' },
        }],
      },
    });

    expect(setGoal).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-dina' }), 'Ship the goal shelf');
    expect(clearGoal).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-dina' }));
    expect(setPermissionMode).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-dina' }), 'approve-for-me');
    expect(snapshot.general.providerApprovalDefaults).toEqual({ codex: 'approve-for-me' });
    expect(setConversationTitle).toHaveBeenCalledOnce();
    expect(setConversationTitle).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-dina' }), expect.stringContaining('Dina'));
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'conversation.goalUpdated', payload: { goal } }),
      expect.objectContaining({ type: 'conversation.goalCleared' }),
      expect.objectContaining({ type: 'snapshot.updated' }),
    ]));
    expect(saveSnapshot).toHaveBeenCalledTimes(3);
    await server.close();
  });

  it('persists selected permissions and model for future workspace agents and Quick Chats', async () => {
    const snapshot = createTestSnapshot();
    snapshot.general.providerApprovalDefaults = { codex: 'ask-for-approval' };
    createAgentInSnapshot(snapshot, { name: 'Original', folder: '/repo', selection: { provider: 'claude' } }, undefined, 'source');
    const agent = snapshot.agents[0]!;
    const { driver, script } = scriptedDriver('claude', { capabilities: { permissionModes: [{ id: 'default' }, { id: 'acceptEdits' }] } });
    const saveSnapshot = vi.fn().mockResolvedValue(undefined);
    const server = new AppBackendServer({ version: 'test', snapshot, saveSnapshot, driverRpc: new ProviderDriverRpc(new Map([['claude', driver]])) });
    const select = (mode: string) => server.handleMessage({ jsonrpc: '2.0', id: 'mode', method: backendMethods.agentPermissionModeUpdate, params: { agentId: agent.id, mode } });
    try {
      await select('acceptEdits');
      expect(script.calls('setPermissionMode').map(call => call.args)).toMatchObject([[{ id: agent.id }, 'acceptEdits']]);
      expect(saveSnapshot).toHaveBeenCalledOnce();
      expect(agent.providerSession).toBeUndefined();
      await expect(select('unsupported')).rejects.toThrow(/Unsupported permission mode/);
      expect(script.calls('setPermissionMode')).toHaveLength(1);
      await server.handleMessage({ jsonrpc: '2.0', id: 'model', method: 'agent/update', params: { input: { id: agent.id, selection: { provider: 'claude', model: 'chosen' } } } });
      const restored = snapshotFromPersistedState(JSON.parse(JSON.stringify(persistedStateFromSnapshot(snapshot))));
      restored.providerConnections = snapshot.providerConnections;
      expect(restored.general.providerApprovalDefaults).toMatchObject({ codex: 'ask-for-approval', claude: 'acceptEdits' });
      createAgentInSnapshot(restored, { name: 'Next', folder: '/repo', selection: { provider: 'claude' } }, undefined, 'next');
      createQuickChatInSnapshot(restored, { selection: { provider: 'claude' } }, undefined, 'chat');
      for (const id of [agent.id, 'next', 'chat']) {
        expect(restored.agents.find(item => item.id === id)?.providerDefaults).toMatchObject({ kind: 'claude', model: 'chosen', permission: 'acceptEdits' });
      }
    } finally { await server.close(); }
  });

  it.each(['workspace', 'quickChat'])('saves the first %s session and steers only that session', async kind => {
    const snapshot = createTestSnapshot();
    snapshot.providerConnections = [{ provider: 'cursor', installed: true, connected: true, checking: false }];
    snapshot.general.providerEnabled = { cursor: true };
    if (kind === 'quickChat') createQuickChatInSnapshot(snapshot, { selection: { provider: 'cursor' } });
    else createAgentInSnapshot(snapshot, { name: 'Workspace', folder: '/repo', selection: { provider: 'cursor' } });
    const agent = snapshot.agents[0]!;
    const { driver, script, sentPrompts, steeredPrompts } = scriptedDriver('cursor', { capabilities: { steerPrompt: true } });
    const session = { kind: 'cursor', conversationId: 'conversation' };
    const atStart: unknown[] = [];
    script.on('sendPrompt', () => {
      script.emit({ type: 'agent.conversationAttached', agentId: agent.id, provider: 'cursor', conversationId: session.conversationId, payload: {} });
      server.emitEvent(turnStarted(agent.id, 'first', { provider: 'cursor', conversationId: session.conversationId }));
      return { providerSession: session, turnId: 'first' };
    });
    let saved: ReturnType<typeof persistedStateFromSnapshot> | undefined;
    const server = new AppBackendServer({ version: 'test', snapshot, saveSnapshot: async value => { saved = structuredClone(persistedStateFromSnapshot(value)); },
      onEvent: event => { if (event.type === 'turn.started') atStart.push(structuredClone(agent.providerSession)); },
      driverRpc: new ProviderDriverRpc(new Map([['cursor', driver]])) });
    try {
      await driver.listModels!(agent);
      expect(agent.providerSession).toBeUndefined();
      await server.handleMessage({ jsonrpc: '2.0', id: 'first', method: 'agent/prompt/send', params: { agentId: agent.id, prompt: 'Begin', expectedSessionId: null } });
      await vi.waitFor(() => expect(atStart).toEqual([session]));
      await vi.waitFor(() => expect(saved && snapshotFromPersistedState(saved).agents[0]?.providerSession).toStrictEqual(session));
      const options = { selection: { model: 'other' }, planMode: true, attachments: [{ type: 'file', path: '/repo/context.txt', name: 'context.txt' }] };
      await server.handleMessage({ jsonrpc: '2.0', id: 'steer', method: 'agent/prompt/steer', params: { agentId: agent.id, prompt: 'Correction', expectedSessionId: companionSessionId(agent), options } });
      expect(steeredPrompts()).toMatchObject([{ agent: { id: agent.id, providerSession: session }, prompt: 'Correction', options }]);
      expect(sentPrompts()).toHaveLength(1);
      expect(agent.providerSession).toStrictEqual(session);
    } finally { await server.close(); }
  });

  it('drops the prior model when an untouched agent switches harnesses before its first prompt', async () => {
    const snapshot = createTestSnapshot();
    createAgentInSnapshot(snapshot, { name: 'Switch', folder: '/repo', selection: { provider: 'codex', model: 'old' } });
    const { id } = snapshot.agents[0]!;
    snapshot.providerConnections = [{ provider: 'cursor', installed: true, connected: true, checking: false }];
    const { driver, sentPrompts } = scriptedDriver('cursor');
    const server = new AppBackendServer({ version: 'test', snapshot, driverRpc: new ProviderDriverRpc(new Map([['cursor', driver]])) });
    try {
      await server.handleMessage({ jsonrpc: '2.0', id: 'switch', method: 'agent/update', params: { input: { id, selection: { provider: 'cursor' } } } });
      await server.handleMessage({ jsonrpc: '2.0', id: 'first', method: 'agent/prompt/send', params: { agentId: id, prompt: 'Begin', expectedSessionId: null } });
      await vi.waitFor(() => expect(snapshot.agents[0]?.providerSession).toMatchObject({ kind: 'cursor' }));
      expect(sentPrompts()).toMatchObject([{ agent: { id, provider: 'cursor' }, prompt: 'Begin' }]);
      expect(snapshot.agents[0]?.providerDefaults).toMatchObject({ kind: 'cursor' });
      expect(snapshot.agents[0]!.providerDefaults?.model).toBeUndefined();
    } finally { await server.close(); }
  });

  it('owns steer and interrupt session mutations', async () => {
    const snapshot = createTestSnapshot();
    snapshot.teams[0]!.agentIds = ['agent-dina'];
    snapshot.agents = [{
      id: 'agent-dina',
      teamId: 'team-test',
      name: 'Dina',
      folder: '/Users/nbonamy/src/agent-workspace',
      provider: 'codex',
      status: { type: 'working' },
      createdAt: '2026-06-13T00:00:00.000Z',
      updatedAt: '2026-06-13T00:00:00.000Z',
    }];
    const { driver, script } = scriptedDriver('codex');
    script.on('steerPrompt', () => ({
      providerSession: { kind: 'codex', conversationId: 'thread-steer' },
      turnId: 'turn-steer',
    }));
    script.on('interrupt', () => ({
      providerSession: { kind: 'codex', conversationId: 'thread-interrupt' },
      turnId: 'turn-interrupt',
    }));
    const steerPrompt = vi.spyOn(driver, 'steerPrompt');
    const interrupt = vi.spyOn(driver, 'interrupt');
    const saveSnapshot = vi.fn().mockResolvedValue(undefined);
    const server = new AppBackendServer({
      version: 'test-version',
      pid: 123,
      snapshot,
      saveSnapshot,
      driverRpc: new ProviderDriverRpc(new Map([['codex', driver]])),
    });

    await expect(server.handleMessage({
      jsonrpc: '2.0',
      id: 'steer',
      method: 'agent/prompt/steer',
      params: {
        agentId: 'agent-dina',
        prompt: ' try smaller ',
        options: { attachments: [{ type: 'file', path: '/tmp/notes.txt', name: 'notes.txt' }] },
      },
    })).resolves.toMatchObject({
      result: {
        agents: [{ id: 'agent-dina', providerSession: { kind: 'codex', conversationId: 'thread-steer' } }],
      },
    });
    await expect(server.handleMessage({
      jsonrpc: '2.0',
      id: 'interrupt',
      method: 'agent/interrupt',
      params: { agentId: 'agent-dina' },
    })).resolves.toMatchObject({
      result: {
        agents: [{ id: 'agent-dina', providerSession: { kind: 'codex', conversationId: 'thread-interrupt' } }],
      },
    });

    expect(steerPrompt).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-dina' }), 'try smaller', {
      attachments: [{ type: 'file', path: '/tmp/notes.txt', name: 'notes.txt' }],
    });
    expect(interrupt).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-dina' }));
    expect(saveSnapshot).toHaveBeenCalledTimes(2);
    expect(saveSnapshot).toHaveBeenCalledWith(snapshot);
    await server.close();
  });

  it('emits an app error event when interrupt fails', async () => {
    const snapshot = createTestSnapshot();
    snapshot.teams[0]!.agentIds = ['agent-dina'];
    snapshot.agents = [{
      id: 'agent-dina',
      teamId: 'team-test',
      name: 'Dina',
      folder: '/Users/nbonamy/src/agent-workspace',
      provider: 'codex',
      status: { type: 'working' },
      createdAt: '2026-06-13T00:00:00.000Z',
      updatedAt: '2026-06-13T00:00:00.000Z',
    }];
    const { driver, script } = scriptedDriver('codex');
    script.on('interrupt', () => { throw new Error('no active turn'); });
    const events: unknown[] = [];
    const server = new AppBackendServer({
      version: 'test-version',
      pid: 123,
      snapshot,
      onEvent: (event) => events.push(event),
      driverRpc: new ProviderDriverRpc(new Map([['codex', driver]])),
    });

    await expect(server.handleMessage({
      jsonrpc: '2.0',
      id: 'interrupt',
      method: 'agent/interrupt',
      params: { agentId: 'agent-dina' },
    })).resolves.toMatchObject({
      result: {
        agents: [{ id: 'agent-dina', status: { type: 'error', message: 'Failed to interrupt Codex: no active turn' } }],
      },
    });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'agent.statusChanged',
        payload: { type: 'error', message: 'Failed to interrupt Codex: no active turn' },
      }),
    ]));
    await server.close();
  });

  it('keeps Codex turn deletion history provider-owned', async () => {
    const snapshot = createTestSnapshot();
    snapshot.teams[0]!.agentIds = ['agent-dina'];
    snapshot.agents = [{
      id: 'agent-dina',
      teamId: 'team-test',
      name: 'Dina',
      folder: '/Users/nbonamy/src/agent-workspace',
      provider: 'codex',
      providerSession: { kind: 'codex', conversationId: 'thread-old' },
      status: { type: 'working' },
      createdAt: '2026-06-13T00:00:00.000Z',
      updatedAt: '2026-06-13T00:00:00.000Z',
    }];
    const { driver, script } = scriptedDriver('codex');
    script.on('deleteTurn', () => ({
      providerSession: { kind: 'codex', conversationId: 'thread-rollback' },
      activeTurnId: null,
    }));
    const deleteTurn = vi.spyOn(driver, 'deleteTurn');
    const events: unknown[] = [];
    const saveSnapshot = vi.fn().mockResolvedValue(undefined);
    const server = new AppBackendServer({
      version: 'test-version',
      pid: 123,
      snapshot,
      saveSnapshot,
      onEvent: (event) => events.push(event),
      driverRpc: new ProviderDriverRpc(new Map([['codex', driver]])),
    });

    await expect(server.handleMessage({
      jsonrpc: '2.0',
      id: 'delete-turn',
      method: 'agent/turn/delete',
      params: { agentId: 'agent-dina', turnId: 'turn-1' },
    })).resolves.toMatchObject({
      result: {
        agents: [{ id: 'agent-dina', providerSession: { kind: 'codex', conversationId: 'thread-rollback' }, status: { type: 'idle' } }],
      },
    });

    expect(deleteTurn).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-dina' }), 'turn-1');
    expect(events).toContainEqual(expect.objectContaining({
      type: 'agent.statusChanged', payload: { type: 'idle' },
    }));
    expect(saveSnapshot).toHaveBeenCalledWith(snapshot);
    await server.close();
  });
});
