import { expect, it } from 'vitest';
import type { Agent, ProviderConversationRef } from '../contracts';
import { agentHasConversation, agentThreadId, matchesResumeConfirmation, otherConversationAgents } from '../conversation-ref';

const agent: Agent = {
  id: 'target', name: 'Target', folder: '/project', provider: 'claude',
  status: { type: 'idle' }, createdAt: '', updatedAt: '',
  providerSession: { kind: 'claude', conversationId: 'current', transport: 'stdio' },
};

it('matches a restored transcript in its own folder and distinguishes the same ID in other folders', () => {
  const restored: Agent = {
    ...agent,
    providerSession: {
      kind: 'claude', transport: 'stdio', conversationId: 'continued',
      transcriptConversationId: 'original', transcriptFolder: '/original',
    },
  };
  const reference: ProviderConversationRef = { provider: 'claude', conversationId: 'original', folder: '/original' };

  expect(agentHasConversation(restored, reference)).toBe(true);
  expect(agentHasConversation(restored, { ...reference, folder: '/unrelated' })).toBe(false);
  expect(agentHasConversation({ ...restored, providerSession: undefined }, reference)).toBe(false);
});

it('confirms only exact attachments on the receiving agent’s host', () => {
  const selected: ProviderConversationRef = { provider: 'codex', conversationId: 'selected' };
  const target: Agent = { ...agent, provider: 'codex', providerSession: { kind: 'codex', conversationId: 'current' } };
  const owner: Agent = { ...target, id: 'owner', providerSession: { kind: 'codex', conversationId: selected.conversationId } };
  const remote: Agent = { ...owner, id: 'remote-owner', remoteConnectionId: 'devbox' };
  const other: Agent = { ...target, id: 'other' };
  const agents = [target, remote, owner, other];
  const confirmation = { currentRef: { provider: 'codex' as const, conversationId: 'current' }, attachedAgentIds: [owner.id] };

  expect(otherConversationAgents(agents, target, selected)).toEqual([owner]);
  expect(matchesResumeConfirmation(agents, target, selected, confirmation)).toBe(true);
  expect(matchesResumeConfirmation(agents, target, selected, { ...confirmation, attachedAgentIds: [remote.id] })).toBe(false);
  expect(matchesResumeConfirmation(agents, target, selected, { ...confirmation, currentRef: null })).toBe(false);
  expect(matchesResumeConfirmation(agents, { ...target, providerSession: undefined }, selected, {
    ...confirmation, currentRef: null,
  })).toBe(true);
});

it('names the live thread as harness/conversation ID, even after a transcript was restored elsewhere', () => {
  expect(agentThreadId(agent)).toBe('claude/current');
  expect(agentThreadId({ ...agent, providerSession: { kind: 'claude', transport: 'stdio', conversationId: 'continued', transcriptConversationId: 'original', transcriptFolder: '/original' } }))
    .toBe('claude/continued');
  expect(agentThreadId({ ...agent, providerSession: undefined })).toBeNull();
});
