import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent, ConversationListInput, ConversationSummary } from '@workspace/core/contracts';
import ConversationHistoryDialog from '../ConversationHistoryDialog.vue';

const agent: Agent = {
  id: 'agent-dina',
  name: 'Dina',
  folder: '~/src/agent-workspace',
  provider: 'codex',
  providerDefaults: { kind: 'codex' },
  providerSession: { kind: 'codex', conversationId: 'thread-current' },
  status: { type: 'idle' },
  createdAt: '2026-06-05T00:00:00.000Z',
  updatedAt: '2026-06-05T00:00:00.000Z',
};

const sessions: ConversationSummary[] = [
  {
    id: 'thread-current',
    title: 'Current work',
    updatedAt: '2026-06-10T09:30:00.000Z',
    messageCount: 12,
    storageState: 'active',
    ref: { provider: 'codex', conversationId: 'thread-current' },
  },
  {
    id: 'thread-old',
    title: 'Older work',
    updatedAt: '2026-06-10T09:00:00.000Z',
    messageCount: 4,
    storageState: 'archived',
    ref: { provider: 'codex', conversationId: 'thread-old' },
  },
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-10T10:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ConversationHistoryDialog', () => {
  it('discovers archived namesakes and can grow the result set beyond the first page', async () => {
    const active = sessions[0]!;
    const archived = { ...sessions[1]!, title: active.title };
    const children = Array.from({ length: 100 }, (_, index) => ({
      ...archived, id: `child-${index}`, parentConversationId: archived.id,
    }));
    const listConversations = vi.fn(async (_id: string, input?: ConversationListInput) =>
      input?.archived ? [archived, ...children, { ...archived, id: 'older-root' }].slice(0, input.limit) : [active]);
    const resumeConversation = vi.fn().mockResolvedValue(undefined);
    const wrapper = mount(ConversationHistoryDialog, { props: { agent, visible: true, listConversations, resumeConversation } });
    await flushPromises();
    const rows = wrapper.findAll('.conversation-history-dialog__row');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text()).toContain('Current');
    expect(rows[1]!.text()).toContain('Archived');
    await wrapper.get('[aria-label="Filter sessions"]').setValue('current');
    await vi.advanceTimersByTimeAsync(200);
    expect(listConversations).toHaveBeenCalledWith(agent.id, { searchTerm: 'current', limit: 100, archived: true });
    await wrapper.findAll('button').find(button => button.text() === 'Show more')!.trigger('click');
    await flushPromises();
    expect(listConversations).toHaveBeenLastCalledWith(agent.id, { searchTerm: 'current', limit: 200, archived: true });
    expect(wrapper.findAll('.conversation-history-dialog__row')).toHaveLength(3);
    await wrapper.findAll('.conversation-history-dialog__row')[1]!.trigger('click');
    expect(resumeConversation).toHaveBeenCalledExactlyOnceWith(agent.id, expect.objectContaining({
      ref: archived.ref, storageState: 'archived',
    }));
    wrapper.unmount();
  });

  it('lists sessions by title and resumes the clicked one at once, guarding against attachments that change meanwhile', async () => {
    const resumeConversation = vi.fn().mockResolvedValue(undefined);
    const original = { ...sessions[1]!, title: sessions[0]!.title, storageState: 'active' as const };
    const teammate = { ...agent, id: 'agent-other', name: 'Other agent',
      providerSession: { kind: 'codex' as const, conversationId: 'thread-old' } };
    const wrapper = mount(ConversationHistoryDialog, {
      props: {
        agent,
        agents: [agent, teammate],
        visible: true,
        listConversations: vi.fn().mockResolvedValue([sessions[0]!, original]),
        resumeConversation,
      },
    });
    await flushPromises();

    expect(wrapper.get('.conversation-history-dialog').classes()).toContain('app-dialog--compact');
    expect(wrapper.find('.app-dialog__title').exists()).toBe(false);
    expect(wrapper.get('.el-dialog__header [aria-label="Filter sessions"]').attributes('placeholder')).toBe('Filter sessions');

    const rows = wrapper.findAll('.conversation-history-dialog__row');
    expect(rows.map(row => row.get('strong').text())).toStrictEqual(['Current work', 'Current work']);
    expect(rows[1]!.text()).not.toContain('thread-old');
    expect(rows[1]!.text()).not.toContain('Other agent');
    expect(rows[0]!.attributes('disabled')).toBeDefined();

    await wrapper.get('[aria-label="Filter sessions"]').setValue('thread-old');
    expect(wrapper.findAll('.conversation-history-dialog__row')).toHaveLength(1);
    await wrapper.get('.conversation-history-dialog__row').trigger('click');
    await flushPromises();

    expect(wrapper.find('.app-dialog__footer').exists()).toBe(false);
    expect(resumeConversation).toHaveBeenCalledExactlyOnceWith('agent-dina', {
      ref: { provider: 'codex', conversationId: 'thread-old' },
      storageState: 'active',
      confirmation: {
        currentRef: { provider: 'codex', conversationId: 'thread-current' },
        attachedAgentIds: ['agent-other'],
      },
    });
    expect(wrapper.emitted('close')).toStrictEqual([[]]);
  });

  it('stays open on the session list with the error when resuming fails', async () => {
    const resumeConversation = vi.fn().mockRejectedValue(new Error('Session is busy'));
    const wrapper = mount(ConversationHistoryDialog, {
      props: { agent, visible: true, listConversations: vi.fn().mockResolvedValue(sessions), resumeConversation },
    });
    await flushPromises();

    await wrapper.findAll('.conversation-history-dialog__row')[1]!.trigger('click');
    await flushPromises();

    expect(wrapper.get('[role="alert"]').text()).toBe('Session is busy');
    expect(wrapper.findAll('.conversation-history-dialog__row')).toHaveLength(2);
    expect(wrapper.emitted('close')).toBeUndefined();
  });
});
