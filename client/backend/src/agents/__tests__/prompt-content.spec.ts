import { describe, expect, it, vi } from 'vitest';
import * as appPlugins from '@workspace/core/app-plugins';
import { computerUsePluginId } from '@workspace/core/app-plugins';
import { product } from '@workspace/core/product';
import { promptWithSelectedReferences } from '../prompt-content';

const computerUse = { type: 'mention' as const, kind: 'plugin' as const, id: computerUsePluginId, value: 'computer-use', label: '@Computer Use' };

describe('promptWithSelectedReferences', () => {
  it('keeps saved Skydive mentions local and stops when the plugin is unavailable', ({ onTestFinished }) => {
    const sky = { ...computerUse, id: 'korus-skydive', label: '@Skydive', value: 'skydive' };
    const enabled = vi.spyOn(appPlugins, 'skydiveBuildEnabled', 'get').mockReturnValue(false);
    onTestFinished(() => enabled.mockRestore());
    const disabled = promptWithSelectedReferences('@Skydive multiply', [sky], true);
    expect(disabled).toContain('Skydive is unavailable');
    expect(disabled).not.toContain('load korus-skydive');
    enabled.mockReturnValue(true);
    const prompt = promptWithSelectedReferences('@Skydive multiply', [sky], true, false);
    expect(prompt).toContain('load korus-skydive');
    expect(prompt).not.toContain('load korus-computer-use');
  });

  it.each([false, true])('tells the model what the Computer Use reference asks for, whether or not the harness sends mentions natively (%s)', native => {
    const prompt = promptWithSelectedReferences('@Computer Use open Safari', [computerUse, { type: 'text', text: ' open Safari' }], native);

    expect(prompt).toContain('<context>');
    expect(prompt).toContain(computerUsePluginId);
    expect(prompt).toContain(`load korus-computer-use and use only ${product.mcpServerName} Computer Use tools`);
  });
});
