import type { Agent } from '@workspace/core/contracts';
import { codexHarnessOptions } from '../../harness-drivers';
import { AgentRegistry } from '../../harness-agent-driver';
import type { ProviderDriverRegistryOptions } from '../../driver-rpc';

/** The options Korus gives the SDK for Codex, with a way to ask what a conversation for an agent is configured with. */
export function codexOptions(options: ProviderDriverRegistryOptions = {}) {
  const agents = new AgentRegistry();
  const harness = codexHarnessOptions(options, agents, () => ({
    mcpAlwaysLoad: false, mcpAutoApproval: true, mcpRequiredServers: true, structuredOutput: true,
  }));
  const context = (agent: Agent) => { agents.set(agent); return { id: agent.id, folder: agent.folder }; };
  return {
    ...harness,
    codex: harness.codex!,
    /** The harness context for an agent, registered so the options can look the agent up. */
    context,
    /** Codex's own configuration keys for a conversation, beyond the options every harness receives. */
    native(agent: Agent, scope?: { mcpServerUrl?: string }) { return harness.codex!.conversationConfig!(context(agent), scope); },
    async configure(agent: Agent) {
      const ctx = context(agent);
      const native = await harness.codex!.conversationConfig!(ctx);
      return {
        config: native.config ?? {},
        servers: harness.mcpServers!(ctx),
        trustedMcpServerName: harness.trustedMcpServerName,
        developerInstructions: harness.instructions!(ctx, { planMode: false }),
      };
    },
  };
}
