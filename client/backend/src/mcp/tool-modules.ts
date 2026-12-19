import type { Skill } from '../bundled-skills/catalog';
import type { McpToolCall } from '@korus-dev/multi-agent-sdk';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { BackendPublishedEvent } from '@workspace/core/contracts';
import { isAppMcpServerName } from '@workspace/core/product';
import { logMain, warnMain } from '../log';
import { toolCatalog, type ToolLoad } from './tool-loading';
import { McpToolError } from './agent-coordinator';
import { errorToolResult, structuredToolResult } from './tool-result';

export type AppMcpToolRequest = {
  agentId: string;
  url: URL;
  turnSignal?: AbortSignal;
};

export type AppMcpSkills = (request: AppMcpToolRequest) => readonly Skill[];

export type AppMcpToolModule = {
  load?: ToolLoad | 'mixed';
  id: string;
  skills?: readonly Skill[];
  owns?: {
    proposedActions?: true;
  };
  register(server: McpServer, surface: AppMcpToolSurface): void;
};

export type AppMcpToolSurface = {
  includes: ReturnType<typeof toolCatalog>;
  proposedActions: boolean;
};

export type AppMcpToolModuleProvider = {
  id: string;
  resolve(request: AppMcpToolRequest): AppMcpToolModule | undefined;
};

/** Bind tools to the authenticated request. An absent context hides the entire family. */
export function toolPlugin<Context>(
  id: string,
  context: (request: AppMcpToolRequest) => Context | null | undefined,
  register: (server: McpServer, context: Context, surface: AppMcpToolSurface) => void,
  options: {
    load?: ToolLoad | 'mixed';
    owns?: AppMcpToolModule['owns'];
    skills?: readonly Skill[] | ((context: Context) => readonly Skill[]);
  } = {},
): AppMcpToolModuleProvider {
  return {
    id,
    resolve(request) {
      const current = context(request);
      if (current == null) return;
      const skills = typeof options.skills === 'function' ? options.skills(current) : options.skills;
      return { id, skills, load: options.load, owns: options.owns, register: (server, surface) => register(server, current, surface) };
    },
  };
}

type TurnPlugin = {
  register(server: McpServer): void;
  present(tool: string, call: McpToolCall): string | undefined;
};

type TurnProvider = {
  id: string;
  load?: ToolLoad;
  toolNames?: readonly string[];
  skills?: readonly Skill[];
  enabled?(): boolean;
  createTurn(signal?: AbortSignal): TurnPlugin;
};
export type AppMcpToolRegistration = AppMcpToolModuleProvider | TurnProvider;
type Turn = { id: string; plugins: Map<string, TurnPlugin>; conversationId?: string; controller?: AbortController };

/** A fresh MCP server per request, one instance of each stateful tool family per turn. */
export class AppMcpToolRegistry {
  private readonly families: TurnProvider[] = [];
  private readonly active = new Map<string, Turn>();
  private readonly replay = new Map<string, Turn>();

  register(registrations: readonly AppMcpToolRegistration[]): AppMcpToolModuleProvider[] {
    return registrations.map(provider => {
      if ('resolve' in provider) return provider;
      this.families.push(provider);
      return toolPlugin(provider.id,
        request => provider.enabled?.() === false ? undefined : request,
        (server, request) => {
          const plugin = request.turnSignal?.aborted ? provider.createTurn(request.turnSignal) : this.instance(provider, this.active.get(request.agentId));
          plugin.register(server);
        },
        { skills: provider.skills, load: provider.load });
    });
  }

  private instance(provider: TurnProvider, turn?: Turn): TurnPlugin {
    if (!turn) return provider.createTurn();
    if (!turn.plugins.has(provider.id)) turn.plugins.set(provider.id, provider.createTurn(turn.controller?.signal));
    return turn.plugins.get(provider.id)!;
  }

  turnSignal(agentId: string): AbortSignal | undefined {
    return this.active.get(agentId)?.controller?.signal;
  }

  handleEvent(event: BackendPublishedEvent): void {
    if (event.type !== 'turn.started' && event.type !== 'turn.completed' && event.type !== 'session.error') return;
    const current = this.active.get(event.agentId);
    const matches = (!event.turnId || current?.id === event.turnId) &&
      (!current?.conversationId || !event.conversationId || current.conversationId === event.conversationId);
    if (event.type === 'turn.started') {
      if (current && matches) return;
      this.active.set(event.agentId, { id: event.turnId, conversationId: event.conversationId, plugins: new Map(), controller: new AbortController() });
    } else {
      if (!matches || (event.type === 'session.error' && event.payload.willRetry)) return;
      this.active.delete(event.agentId);
    }
    current?.controller?.abort();
  }

  readonly presentToolCall = (call: McpToolCall & { agentId?: string; turnId?: string }) => {
    const { agentId, turnId } = call;
    if (!agentId || !turnId || !isAppMcpServerName(call.server)) return;
    const tool = call.tool.replaceAll('_', '-');
    const family = this.families.find(({ id, toolNames }) => toolNames?.includes(tool) || tool.startsWith(`${id}-`));
    if (!family) return;
    const live = this.active.get(agentId);
    if (live?.id === turnId) return this.instance(family, live).present(tool, call);
    // Historical state lasts only for the synchronous snapshot pass.
    if (!this.replay.size) queueMicrotask(() => this.replay.clear());
    if (this.replay.get(agentId)?.id !== turnId) this.replay.set(agentId, { id: turnId, plugins: new Map() });
    return this.instance(family, this.replay.get(agentId)).present(tool, call);
  };

  clear(): void {
    for (const turn of this.active.values()) turn.controller?.abort();
    this.active.clear();
    this.replay.clear();
  }
}

export function resolveAppMcpToolModules(
  providers: readonly AppMcpToolModuleProvider[],
  request: AppMcpToolRequest,
): AppMcpToolModule[] {
  const providerIds = new Set<string>();
  const moduleIds = new Set<string>();
  const modules: AppMcpToolModule[] = [];

  for (const provider of providers) {
    if (providerIds.has(provider.id)) throw new Error(`Duplicate MCP tool module provider '${provider.id}'.`);
    providerIds.add(provider.id);
    const module = provider.resolve(request);
    if (!module) continue;
    if (moduleIds.has(module.id)) throw new Error(`Duplicate MCP tool module '${module.id}'.`);
    moduleIds.add(module.id);
    modules.push(module);
  }

  return modules;
}

export function registerAppMcpToolModules(server: McpServer, modules: readonly AppMcpToolModule[], url: URL): void {
  const surface: AppMcpToolSurface = {
    includes: toolCatalog(url),
    proposedActions: !modules.some(module => module.owns?.proposedActions),
  };
  for (const module of modules) {
    if (module.load === 'mixed' || surface.includes(module.load)) module.register(server, surface);
  }
}

export async function loggedToolResult(
  tool: string,
  details: Record<string, unknown>,
  run: () => unknown,
): Promise<CallToolResult> {
  logMain('mcp-tool', 'start', { tool, ...details });
  try {
    const result = structuredToolResult(await run());
    logMain('mcp-tool', 'success', {
      tool,
      structuredKeys: Object.keys(result.structuredContent ?? {}),
    });
    return result;
  } catch (error) {
    const message = error instanceof McpToolError || error instanceof Error ? error.message : String(error);
    warnMain('mcp-tool', 'error', { tool, message });
    return errorToolResult(message);
  }
}
