import * as runtime from '@korus-dev/multi-agent-sdk/runtime';
import { withDiscoveredRuntimePath, resolveRuntimeExecutable } from '@workspace/core/runtime-discovery';
import type { ProviderHomeSettings } from '@workspace/core/contracts/provider-setup';
export { cursorHome, cursorVersion, cursorEnvironment } from '@korus-dev/multi-agent-sdk/runtime';
export function resolveCursorExecutable(resolve: (name: string) => string | null = resolveRuntimeExecutable) {
  return resolve('agent') ?? resolve('cursor-agent') ?? resolve('grok');
}
export const cursorRuntime = (home?: ProviderHomeSettings) => runtime.cursorRuntime(home, withDiscoveredRuntimePath(undefined));
