import { describe, expect, it } from 'vitest';
import { defaultHarnessProvider, defaultProviderCapabilities, previousConversationStorage } from '../provider-capabilities';

describe('previous conversation lookup', () => {
  it.each([
    { conversationArchive: true, storage: 'archived' },
    { conversationArchive: false, storage: 'active' },
  ])('looks in $storage conversations when conversationArchive=$conversationArchive', ({ conversationArchive, storage }) => {
    const capabilities = defaultProviderCapabilities(defaultHarnessProvider);
    const original = capabilities.conversationArchive;
    try {
      capabilities.conversationArchive = conversationArchive;
      expect(previousConversationStorage(defaultHarnessProvider)).toBe(storage);
    } finally {
      capabilities.conversationArchive = original;
    }
  });
});

describe('permission presentation', () => {
  it('labels Cursor permissions and warns about full access', () => {
    expect(defaultProviderCapabilities('cursor').permissionModes).toMatchObject([
      { id: 'default', label: { key: 'permissions.cursor.default.label' }, description: { key: 'permissions.cursor.default.description' } },
      { id: 'full-access', label: { key: 'permissions.cursor.fullAccess.label' }, description: { key: 'permissions.cursor.fullAccess.description' }, dangerous: true },
    ]);
  });

  it('labels Claude permissions and warns about bypassing checks', () => {
    expect(defaultProviderCapabilities('claude').permissionModes).toMatchObject([
      { id: 'default', label: { key: 'permissions.claude.default.label' } },
      { id: 'acceptEdits', label: { key: 'permissions.claude.acceptEdits.label' } },
      { id: 'dontAsk', label: { key: 'permissions.claude.dontAsk.label' } },
      { id: 'auto', label: { key: 'permissions.claude.auto.label' } },
      { id: 'bypassPermissions', dangerous: true },
    ]);
  });
});
