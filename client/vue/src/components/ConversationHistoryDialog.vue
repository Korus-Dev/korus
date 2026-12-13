<template>
  <el-dialog
    class="app-dialog app-dialog--compact conversation-history-dialog"
    :model-value="visible"
    :teleported="false"
    width="520px"
    :aria-label="t('sessions.resume')"
    destroy-on-close
    @update:model-value="onVisibilityChanged"
  >
    <template #header>
      <h2 v-if="review" class="app-dialog__title">{{ t('sessions.confirmTitle') }}</h2>
      <label v-else class="conversation-history-dialog__filter">
        <SearchIcon aria-hidden="true" />
        <input
          ref="filterInput"
          class="app-field app-field--borderless"
          v-model="history.query.value"
          type="search"
          :placeholder="t('sessions.filter')"
          :aria-label="t('sessions.filter')"
          autocomplete="off"
          spellcheck="false"
        >
      </label>
    </template>

    <section v-if="review" class="conversation-history-dialog__body">
      <p>{{ t('sessions.resumeOnAgent', { agent: review.agentName }) }}</p>
      <dl class="conversation-history-dialog__review">
        <dt>{{ t('sessions.currentTitle') }}</dt>
        <dd v-if="review.confirmation.currentRef">
          {{ review.currentTitle }} <code>{{ review.confirmation.currentRef.conversationId }}</code>
        </dd>
        <dd v-else>{{ t('sessions.noCurrentSession') }}</dd>
        <dt>{{ t('sessions.selectedSession') }}</dt>
        <dd>{{ review.selectedTitle }} <code>{{ review.session.ref.conversationId }}</code></dd>
      </dl>
      <p v-if="review.owners">{{ t('sessions.sharedResume', { agents: review.owners }) }}</p>
      <p v-if="review.newTitle">{{ t('sessions.renameOnResume', { title: review.newTitle }) }}</p>
      <p v-if="staleReview || history.error.value" class="conversation-history-dialog__state--error" role="alert">
        {{ staleReview ? t('sessions.staleReview') : history.error.value }}
      </p>
    </section>
    <section v-else class="conversation-history-dialog__body">
      <div class="conversation-history-dialog__sessions" aria-live="polite">
        <p v-if="history.loading.value" class="conversation-history-dialog__state">{{ t('sessions.loading') }}</p>
        <p v-else-if="history.error.value" class="conversation-history-dialog__state conversation-history-dialog__state--error">{{ history.error.value }}</p>
        <p v-else-if="history.filteredSessions.value.length === 0" class="conversation-history-dialog__state">
          {{ history.sessions.value.length === 0 ? t('sessions.none') : t('sessions.noMatch') }}
        </p>
        <template v-else>
          <button
            v-for="{ session, owners } in rows"
            :key="session.id"
            class="conversation-history-dialog__row agent-ui-interactive"
            :class="{ 'conversation-history-dialog__row--current': history.isCurrentSession(session) }"
            type="button"
            :disabled="!history.canResume(session)"
            @click="reviewSession(session)"
          >
            <MessageCircleIcon aria-hidden="true" />
            <span class="conversation-history-dialog__identity">
              <strong :class="{ 'conversation-history-dialog__title--empty': !session.title.trim() }">{{ history.sessionTitle(session) }}</strong>
              <code>{{ session.ref.conversationId }}</code>
              <small v-if="owners">{{ t('sessions.attachedTo', { agents: owners }) }}</small>
            </span>
            <span v-if="history.isCurrentSession(session)" class="conversation-history-dialog__badge">{{ t('sessions.current') }}</span>
            <span v-else-if="session.storageState === 'archived'" class="conversation-history-dialog__badge">{{ t('sessions.archived') }}</span>
            <small>{{ relativeSessionDate(session.updatedAt, Date.now(), t) }}</small>
          </button>
        </template>
        <button v-if="history.hasMore.value && !history.loading.value && !history.error.value"
          class="app-button app-button--tertiary conversation-history-dialog__more" type="button" @click="history.loadMore()">
          {{ t('sessions.showMore') }}
        </button>
      </div>
    </section>
    <template v-if="review" #footer>
      <div class="app-dialog__footer">
        <button ref="backButton" class="app-button app-button--tertiary" type="button"
          :disabled="history.resumingSessionId.value !== null" @click="backToSessions">{{ t('sessions.back') }}</button>
        <button class="app-button app-button--primary" type="button"
          :disabled="staleReview || !history.canResume(review.session)" @click="confirmResume">{{ t('sessions.resume') }}</button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { IconSearch as SearchIcon } from '@tabler/icons-vue';
import type { Agent, ConversationListInput, ConversationResumeTarget, ConversationSummary } from '@workspace/core/contracts';
import { agentDisplayName } from '@workspace/core/agent-display';
import { conversationRefFromAgent, matchesResumeConfirmation, otherConversationAgents } from '@workspace/core/conversation-ref';
import { formatConversationTitle, shouldSyncConversationTitleFromAgent } from '@workspace/core/conversation-title';
import { defaultProviderCapabilities } from '@workspace/core/provider-capabilities';
import { MessageCircleIcon } from '../shared/icons/app-icons';
import { relativeSessionDate, useSessionHistory } from './use-session-history';

const props = withDefaults(defineProps<{
  agent: Agent;
  agents?: readonly Agent[];
  listConversations?: (agentId: string, input?: ConversationListInput) => Promise<ConversationSummary[]>;
  resumeConversation?: (agentId: string, target: ConversationResumeTarget) => Promise<void>;
  visible: boolean;
}>(), {
  listConversations: async () => [],
  agents: () => [],
  resumeConversation: async () => undefined,
});

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const filterInput = ref<HTMLInputElement | null>(null);
const backButton = ref<HTMLButtonElement | null>(null);
const review = shallowRef<{
  agentId: string;
  agentName: string;
  folder: string | null;
  session: ConversationSummary;
  confirmation: NonNullable<ConversationResumeTarget['confirmation']>;
  currentTitle: string;
  selectedTitle: string;
  owners: string;
  newTitle: string | null;
} | null>(null);
const history = useSessionHistory({
  agent: () => props.agent,
  visible: () => props.visible,
  listConversations: (agentId, input) => props.listConversations(agentId, input),
  resumeConversation: (agentId, conversationRef) => props.resumeConversation(agentId, conversationRef),
  translate: t,
});

watch(() => props.visible, async (visible) => {
  review.value = null;
  if (!visible) return;
  await nextTick();
  filterInput.value?.focus();
}, { immediate: true });

const rows = computed(() => history.filteredSessions.value.map(session => ({
  session, owners: otherConversationAgents(props.agents, props.agent, session.ref).map(agentDisplayName).join(', '),
})));

function titleOnResume(agent: Agent): string | null {
  return defaultProviderCapabilities(agent.provider).conversationTitle && shouldSyncConversationTitleFromAgent(agent)
    ? formatConversationTitle(agent) : null;
}

const staleReview = computed(() => {
  const selected = review.value;
  return Boolean(selected && (props.agent.id !== selected.agentId || props.agent.folder !== selected.folder
    || props.agent.provider !== selected.session.ref.provider || titleOnResume(props.agent) !== selected.newTitle
    || !matchesResumeConfirmation(props.agents, props.agent, selected.session.ref, selected.confirmation)));
});

async function reviewSession(session: ConversationSummary): Promise<void> {
  if (!history.canResume(session)) return;
  const agent = props.agent;
  const current = history.sessions.value.find(history.isCurrentSession);
  const owners = otherConversationAgents(props.agents, agent, session.ref);
  review.value = {
    agentId: agent.id, agentName: agentDisplayName(agent), folder: agent.folder, session,
    confirmation: {
      currentRef: conversationRefFromAgent(agent),
      attachedAgentIds: owners.map(owner => owner.id),
    },
    currentTitle: current ? history.sessionTitle(current) : agent.conversationTitle ?? '',
    selectedTitle: history.sessionTitle(session),
    owners: owners.map(agentDisplayName).join(', '),
    newTitle: titleOnResume(agent),
  };
  await nextTick();
  backButton.value?.focus();
}

async function backToSessions(): Promise<void> {
  review.value = null;
  history.error.value = null;
  await nextTick();
  filterInput.value?.focus();
}

async function confirmResume(): Promise<void> {
  const selected = review.value;
  if (!selected || staleReview.value) return;
  if (await history.resume(selected.session, selected.confirmation) && review.value === selected) emit('close');
}

function onVisibilityChanged(visible: boolean): void {
  if (!visible) emit('close');
}
</script>

<style scoped>
.conversation-history-dialog__body {
  padding: var(--space-4) var(--space-6) var(--space-6);
}

.conversation-history-dialog__filter {
  display: grid;
  grid-template-columns: var(--icon-md) minmax(0, 1fr);
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-4) var(--space-6);
}

.conversation-history-dialog__filter svg {
  width: var(--icon-md);
  height: var(--icon-md);
  color: var(--color-text-muted);
}

.conversation-history-dialog__filter input {
  min-width: 0;
  padding: 0;
  border: 0;
  color: var(--color-text);
  background: transparent;
  font: inherit;
}

.conversation-history-dialog__sessions {
  max-height: min(48vh, 360px);
  overflow-y: auto;
}

.conversation-history-dialog__row {
  width: 100%;
  min-height: 38px;
  display: grid;
  grid-template-columns: var(--icon-md) minmax(0, 1fr) auto auto;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-2) var(--space-6);
  border: 0;
  border-radius: var(--radius-md);
  --agent-ui-state-rest-foreground: var(--color-text);
  text-align: left;
}

.conversation-history-dialog__row > svg {
  width: var(--icon-md);
  height: var(--icon-md);
  color: var(--color-text-muted);
}

.conversation-history-dialog__row strong {
  min-width: 0;
  overflow: hidden;
  font-size: var(--font-size-13);
  font-weight: var(--font-weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conversation-history-dialog__identity {
  display: grid;
  min-width: 0;
}

.conversation-history-dialog__identity code,
.conversation-history-dialog__review code {
  display: block;
  color: var(--color-text-muted);
  font-size: var(--font-size-11);
  overflow-wrap: anywhere;
}

.conversation-history-dialog__identity small {
  overflow: hidden;
  text-overflow: ellipsis;
}

.conversation-history-dialog__review {
  display: grid;
  gap: var(--space-4) var(--space-8);
  grid-template-columns: auto minmax(0, 1fr);
}

.conversation-history-dialog__review dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.conversation-history-dialog__row small {
  color: var(--color-text-muted);
  font-size: var(--font-size-11);
  white-space: nowrap;
}

.conversation-history-dialog__title--empty {
  color: var(--color-text-muted);
  font-style: italic;
}

.conversation-history-dialog__badge {
  padding: 1px var(--space-3);
  border-radius: var(--radius-full);
  color: var(--color-text-muted);
  background: var(--color-surface-base);
  font-size: var(--font-size-11);
}

.conversation-history-dialog__state {
  margin: var(--space-16) 0;
  color: var(--color-text-muted);
  text-align: center;
}

.conversation-history-dialog__state--error {
  color: var(--color-error);
}

.conversation-history-dialog__more {
  display: block;
  margin: var(--space-4) auto 0;
}
</style>
