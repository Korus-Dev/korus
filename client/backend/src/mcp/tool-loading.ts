import type { PromptPart } from '@korus-dev/multi-agent-sdk';
import { isAppPlugin, type computerUsePluginId, type skydivePluginId } from '@workspace/core/app-plugins';
import { deferredMcpServerName, product } from '@workspace/core/product';

/** Only the selection category goes on the URL. No recipient or prompt text is included. */
export function appMcpEndpoints(url: string, alwaysLoad: boolean, content: readonly PromptPart[] = []) {
  const app = { name: product.mcpServerName, url };
  if (!alwaysLoad) return [app];

  const selected = new Set<string>();
  for (const part of content) {
    if (part.type !== 'mention') continue;
    if (part.kind === 'plugin' && isAppPlugin(part.id)) selected.add(part.id);
    if (part.kind === 'custom' && part.value === 'agent:' + part.id &&
      (part.groupId === 'agents' || part.groupId?.startsWith('mission:'))) selected.add('agent');
  }
  const endpoint = new URL(url);
  for (const id of [...selected].sort()) endpoint.searchParams.append('selected', id);
  endpoint.searchParams.set('catalog', 'direct');
  const direct = { name: app.name, url: endpoint.href, alwaysLoad: true };
  endpoint.searchParams.set('catalog', 'deferred');
  return [direct, { name: deferredMcpServerName, url: endpoint.href }];
}

export type ToolLoad = 'always' | 'workflow' | 'agent' | typeof computerUsePluginId | typeof skydivePluginId;

/** Partitions already eligible tools. An unpartitioned request gets the complete catalog. */
export function toolCatalog(url: URL) {
  const catalog = url.searchParams.get('catalog');
  const selected = url.searchParams.getAll('selected');
  return (load?: ToolLoad) => {
    if (catalog === 'review') return load === 'always' || load === 'agent';
    const direct = load === 'always' || load === 'workflow' || (load !== undefined && selected.includes(load));
    return !catalog || (catalog === 'direct') === direct;
  };
}
