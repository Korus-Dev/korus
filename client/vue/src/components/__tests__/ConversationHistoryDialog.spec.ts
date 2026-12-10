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
    const wrapper = mount(ConversationHistoryDialog, { props: { agent, visible: true, listConversations } });
    await flushPromises();
    expect(wrapper.findAll('.conversation-history-dialog__row').map(row => row.text())).toEqual([
      'Current workCurrent30m ago', 'Current workArchived1h ago',
    ]);
    await wrapper.get('[aria-label="Filter sessions"]').setValue('current');
    await vi.advanceTimersByTimeAsync(200);
    expect(listConversations).toHaveBeenCalledWith(agent.id, { searchTerm: 'current', limit: 100, archived: true });
    await wrapper.findAll('button').find(button => button.text() === 'Show more')!.trigger('click');
    await flushPromises();
    expect(listConversations).toHaveBeenLastCalledWith(agent.id, { searchTerm: 'current', limit: 200, archived: true });
    expect(wrapper.findAll('.conversation-history-dialog__row')).toHaveLength(3);
    wrapper.unmount();
  });

  it('renders a compact filterable session list and resumes the selected session', async () => {
    const resumeConversation = vi.fn().mockResolvedValue(undefined);
    const wrapper = mount(ConversationHistoryDialog, {
      props: {
        agent,
        visible: true,
        listConversations: vi.fn().mockResolvedValue(sessions),
        resumeConversation,
      },
    });
    await flushPromises();

    expect(wrapper.get('.conversation-history-dialog').classes()).toContain('app-dialog--compact');
    expect(wrapper.find('.app-dialog__title').exists()).toBe(false);
    expect(wrapper.get('.el-dialog__header [aria-label="Filter sessions"]').attributes('placeholder')).toBe('Filter sessions');

    const rows = wrapper.findAll('.conversation-history-dialog__row');
    expect(rows.map((row) => row.text())).toStrictEqual(['Current workCurrent30m ago', 'Older workArchived1h ago']);
    expect(rows[0]!.attributes('disabled')).toBeDefined();

    await wrapper.get('[aria-label="Filter sessions"]').setValue('older');
    expect(wrapper.findAll('.conversation-history-dialog__row')).toHaveLength(1);
    await wrapper.get('.conversation-history-dialog__row').trigger('click');
    await flushPromises();

    expect(resumeConversation).toHaveBeenCalledWith('agent-dina', {
      ref: { provider: 'codex', conversationId: 'thread-old' },
      storageState: 'archived',
    });
    expect(wrapper.emitted('close')).toStrictEqual([[]]);
  });
});
