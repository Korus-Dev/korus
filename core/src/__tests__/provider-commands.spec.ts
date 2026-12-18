import { expect, it, vi } from 'vitest';
import * as capabilities from '../provider-capabilities';
import { defaultProviderCommands } from '../provider-commands';

it.each(['codex', 'claude', 'cursor', 'antigravity'] as const)('appends unambiguous Korus commands to the %s catalog', provider => {
  const native = capabilities.defaultProviderCapabilities(provider).commands ?? [];
  const commands = defaultProviderCommands(provider);
  expect(commands.every(command => command.provider === provider)).toBe(true);
  expect(commands.slice(0, native.length)).toStrictEqual(native);
  expect(commands.slice(native.length)).toMatchObject(
    ['review', 'design', 'visualize', 'mission', 'delegate', 'worktree'].map(name => ({
      id: `app.${name}`, provider, slashName: name, submitOnSelect: true,
    })),
  );
  expect(new Set(commands.map(command => command.slashName)).size).toBe(commands.length);
});

it('reflects changes to the same engine’s advertised slash commands', () => {
  const provider = capabilities.defaultHarnessProvider;
  const base = capabilities.defaultProviderCapabilities(provider);
  const command = { provider, id: 'native.summarize', name: 'summarize', slashName: 'compact', submitOnSelect: true };
  const catalog = vi.spyOn(capabilities, 'defaultProviderCapabilities');
  try {
    catalog.mockReturnValue({ ...base, commands: [] });
    const app = defaultProviderCommands(provider);
    catalog.mockReturnValue({ ...base, commands: [command] });
    expect(defaultProviderCommands(provider)).toStrictEqual([command, ...app]);
  } finally { catalog.mockRestore(); }
});
