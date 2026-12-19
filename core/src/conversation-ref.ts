import { sameConversationRef, sessionConversationRef, sessionHasConversation } from '@korus-dev/multi-agent-sdk/contracts';
import type { Agent, ConversationResumeTarget, ProviderConversationRef } from './contracts';

/** The conversation an agent continues, in its folder; null before it has one. */
export function conversationRefFromAgent(agent: Agent): ProviderConversationRef | null {
  return agent.providerSession ? sessionConversationRef(agent.providerSession, agent.folder) : null;
}

/** The agent's live thread as `<harness>/<conversation ID>`, the form users copy and paste between tools. */
export function agentThreadId(agent: Agent): string | null {
  return agent.providerSession ? `${agent.provider}/${agent.providerSession.conversationId}` : null;
}

export function agentHasConversation(agent: Agent, ref: ProviderConversationRef): boolean {
  if (!agent.providerSession || !sessionHasConversation(agent.providerSession, ref)) return false;
  if (!('folder' in ref) || ref.folder === agent.folder) return true;
  const current = conversationRefFromAgent(agent);
  return current !== null && sameConversationRef(current, ref);
}

export function otherConversationAgents(agents: readonly Agent[], receiver: Agent, ref: ProviderConversationRef): Agent[] {
  return agents.filter(agent => agent.id !== receiver.id && agent.remoteConnectionId === receiver.remoteConnectionId
    && agentHasConversation(agent, ref));
}

export function matchesResumeConfirmation(
  agents: readonly Agent[],
  receiver: Agent,
  ref: ProviderConversationRef,
  confirmation: NonNullable<ConversationResumeTarget['confirmation']>,
): boolean {
  const current = conversationRefFromAgent(receiver);
  const expected = confirmation.currentRef;
  if (current && expected ? !sameConversationRef(current, expected) : current !== expected) return false;
  const attached = otherConversationAgents(agents, receiver, ref);
  return attached.length === confirmation.attachedAgentIds.length
    && attached.every(agent => confirmation.attachedAgentIds.includes(agent.id));
}
