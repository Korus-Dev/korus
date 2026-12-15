import type { McpToolCall } from '@korus-dev/multi-agent-sdk';
import { isAppMcpServerName } from '@workspace/core/product';
import { registerInAppBrowserTools, type InAppBrowserClient } from './browser-tools';
import { ComputerUsePlugin, registerComputerUseTools, type ComputerUseClient } from './computer-use-tools';
import { registerReviewTools } from './review-tools';
import type { ReviewToolRegistry } from '../review/review-tool-registry';
import type { AppMcpToolModule, AppMcpToolModuleProvider, AppMcpToolRequest } from './tool-modules';

export function createComputerUseToolModuleProvider(
  client: ComputerUseClient | undefined,
  enabled: () => boolean,
) {
  const active = new Map<string, ComputerUsePlugin>();
  const replay = new Map<string, ComputerUsePlugin>();
  return {
    id: 'computer-use',
    turnStarted(agentId: string, turnId: string) {
      if (client) active.set(agentId, new ComputerUsePlugin(turnId));
    },
    turnEnded(agentId: string, turnId?: string) {
      if (!turnId || active.get(agentId)?.turnId === turnId) active.delete(agentId);
    },
    clear: () => active.clear(),
    resolve({ agentId }: AppMcpToolRequest): AppMcpToolModule | undefined {
      if (!client || !enabled()) return;
      const plugin = active.get(agentId);
      return { id: 'computer-use', register: server => plugin ? plugin.register(server, client) : registerComputerUseTools(server, client) };
    },
    presentToolCall(call: McpToolCall & { agentId?: string; turnId?: string }) {
      const { agentId, turnId } = call;
      if (!agentId || !turnId || !isAppMcpServerName(call.server)) return;
      const tool = call.tool.replaceAll('_', '-');
      if (!tool.startsWith('computer-use-')) return;
      const live = active.get(agentId);
      if (live?.turnId === turnId) return live.present(tool, call);
      // A snapshot presents earlier turns synchronously. Discard their names after that pass.
      if (!replay.size) queueMicrotask(() => replay.clear());
      if (replay.get(agentId)?.turnId !== turnId) replay.set(agentId, new ComputerUsePlugin(turnId));
      return replay.get(agentId)!.present(tool, call);
    },
  };
}

export function createBrowserToolModuleProvider(
  client: InAppBrowserClient | undefined,
): AppMcpToolModuleProvider {
  return {
    id: 'in-app-browser',
    resolve: ({ agentId }) => client ? {
      id: 'in-app-browser',
      register: server => registerInAppBrowserTools(server, agentId, client),
    } : undefined,
  };
}

export function createReviewToolModuleProvider(
  registry: ReviewToolRegistry | undefined,
): AppMcpToolModuleProvider {
  return {
    id: 'review',
    resolve: ({ agentId, url }) => {
      const context = registry?.resolve(agentId, url.searchParams.get('reviewContextId'));
      return context ? {
        id: 'review',
        register: server => registerReviewTools(server, context),
      } : undefined;
    },
  };
}
