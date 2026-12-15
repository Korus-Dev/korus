import type { ProviderPluginSummary } from './contracts/provider';

/** The id of the Computer Use plugin Korus lists for every harness, in place of any harness's own. */
export const computerUsePluginId = 'korus-computer-use';
export const skydivePluginId = 'korus-skydive';

/** Gate both the native helper and runtime discovery, even with a stale local build. */
export const skydiveBuildEnabled: boolean = false;

export const skydivePlugin: ProviderPluginSummary = {
  id: skydivePluginId, name: 'skydive', displayName: 'Skydive',
  shortDescription: 'Hand a task to Skydive on this Mac', enabled: true,
};

/** Plugins Korus provides itself: the harness neither lists nor receives them natively. */
export function isAppPlugin(pluginId: string): boolean {
  return pluginId === computerUsePluginId || pluginId === skydivePluginId;
}

export const computerUsePlugin: ProviderPluginSummary = {
  id: computerUsePluginId,
  name: 'computer-use',
  displayName: 'Computer Use',
  shortDescription: 'Control macOS apps',
  enabled: true,
};
