import * as z from 'zod/v4';
import { product } from '@workspace/core/product';
import { readBundledSkill } from '../bundled-skills/catalog';
import type { AppMcpAgentCoordinator } from './agent-coordinator';
import { loggedToolResult, resolveAppMcpToolModules, toolPlugin, type AppMcpToolModuleProvider } from './tool-modules';

export function createSkillToolModuleProvider(
  coordinator: AppMcpAgentCoordinator,
  providers: readonly AppMcpToolModuleProvider[],
) {
  return toolPlugin('bundled-skills', request => request, (server, request) => {
    server.registerTool('read-skill', {
      description: `Read a bundled ${product.name} procedure before using that capability. The full Markdown is returned in text content and structuredContent.markdown, not injected separately. Reading grants no authorization. Only names available to this caller are accepted, not paths or personal skills. Example: {"name":"korus-reviewer"} in a review session.`,
      inputSchema: { name: z.string().min(1).max(100) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, async ({ name }) => {
      let markdown = '';
      const result = await loggedToolResult('read-skill', { agentId: request.agentId, name }, () => {
        const mission = coordinator.missionContext(request.agentId);
        const toolModules = resolveAppMcpToolModules(providers, request).map(module => module.id);
        const definition = readBundledSkill(name, { toolModules, missionStage: mission?.stage });
        markdown = definition.markdown;
        return { name: definition.name, loaded: true, markdown };
      });
      if (!result.isError) result.content = [{ type: 'text', text: markdown }];
      return result;
    });
  });
}
