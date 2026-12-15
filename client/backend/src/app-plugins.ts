import { computerUsePlugin, skydivePlugin } from '@workspace/core/app-plugins';
import type { ProviderPluginSummary } from '@workspace/core/contracts';

/** A harness's own Computer Use plugins (Codex bundles two); Korus's replaces them. */
const nativeComputerUse = /computer[-_ ]?use/i;

/** The desktop can attach after startup. Only Computer Use actions wait for a stale probe. */
export function computerUseAvailability(enabled: () => boolean, inspect: () => Promise<unknown>) {
  let granted = false;
  let checkedAt = 0;
  let pending: Promise<void> | undefined;

  function invalidate() {
    granted = false;
    checkedAt = 0;
    pending = undefined;
  }

  function refresh(): Promise<void> {
    if (!enabled()) {
      invalidate();
      return Promise.resolve();
    }
    if (pending) return pending;
    const probe = Promise.resolve().then(inspect).then(status =>
      !!status && typeof status === 'object' &&
      'available' in status && status.available === true &&
      'accessibilityTrusted' in status && status.accessibilityTrusted === true &&
      'screenCaptureTrusted' in status && status.screenCaptureTrusted === true
    ).catch(() => false).then(ready => {
      // A disabled or replaced session must not inherit a late success.
      if (pending !== probe) return;
      pending = undefined;
      granted = ready && enabled();
      checkedAt = Date.now();
    });
    pending = probe;
    return probe;
  }

  return {
    available: () => enabled() && granted,
    refresh,
    invalidate,
    refreshIfStale: () => pending ?? (!checkedAt || Date.now() - checkedAt >= 30_000 ? refresh() : undefined),
  };
}

/** The plugins to offer in the composer: the harness's own, minus its Computer Use, plus Korus's when it is on. */
export function composePluginCatalog(native: readonly ProviderPluginSummary[], options: { computerUse: boolean; skydive?: boolean }): ProviderPluginSummary[] {
  return [
    ...native.filter(plugin => !nativeComputerUse.test(plugin.id) && !nativeComputerUse.test(plugin.name)),
    ...(options.computerUse ? [computerUsePlugin] : []),
    ...(options.skydive ? [skydivePlugin] : []),
  ];
}
