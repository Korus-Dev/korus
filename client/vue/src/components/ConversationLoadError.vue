<template>
  <div class="conversation-load-error" role="alert">
    <div
      class="conversation-load-error__illustration"
      data-testid="conversation-load-error-illustration"
      aria-hidden="true"
    >
      <MessageCircleXIcon />
    </div>
    <div v-if="missing" class="conversation-load-error__copy">
      <h1>{{ $t('surface.conversationPane.chatUnavailable') }}</h1>
      <p>{{ $t('surface.conversationPane.chatUnavailableReason') }}</p>
    </div>
    <div v-else class="conversation-load-error__copy">
      <h1>{{ $t('surface.conversationPane.historyLoadFailed') }}</h1>
      <p>{{ $t('surface.conversationPane.historyLoadFailedReason') }}</p>
    </div>
    <div class="conversation-load-error__actions">
      <button class="app-button agent-ui-interactive" :class="missing ? 'app-button--tertiary' : 'app-button--secondary'"
        :data-variant="missing ? undefined : 'primary'" type="button" :disabled="loading" @click="emit('retry')">
        {{ $t('surface.conversationPane.retryHistory') }}
      </button>
      <button v-if="missing && restartAgent" data-variant="primary" class="app-button app-button--secondary agent-ui-interactive" type="button" :disabled="loading" @click="restartAgent()">
        {{ $t('agents.menu.restart') }}
      </button>
      <button v-if="missing && closeAgent" data-variant="primary" data-appearance="solid" class="app-button app-button--primary agent-ui-interactive" type="button" :disabled="loading" @click="closeAgent()">
        {{ $t('common.close') }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { MessageCircleXIcon } from '../shared/icons/app-icons';

defineProps<{ loading: boolean; missing?: boolean; restartAgent?: () => void; closeAgent?: () => void }>();

const emit = defineEmits<{
  retry: [];
}>();
</script>

<style scoped>
.conversation-load-error {
  display: grid;
  justify-items: center;
  gap: var(--space-8);
  width: min(100%, 520px);
  margin: auto;
  padding: var(--space-12);
  text-align: center;
  transform: translateY(calc(var(--space-32) * -1));
}

.conversation-load-error__illustration {
  display: grid;
  width: 72px;
  height: 72px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-full);
  place-items: center;
  color: var(--color-text-muted);
  background: var(--color-surface-low);
}

.conversation-load-error__illustration svg {
  width: 38px;
  height: 38px;
  stroke-width: 1.5;
}

.conversation-load-error__copy {
  display: grid;
  gap: var(--space-3);
}

.conversation-load-error__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-4);
}

.conversation-load-error h1,
.conversation-load-error p {
  margin: 0;
}

.conversation-load-error h1 {
  color: var(--color-text);
  font-size: var(--font-size-24);
  font-weight: 650;
  line-height: 1.25;
}

.conversation-load-error p {
  color: var(--color-text-muted);
  font-size: var(--font-size-14);
  line-height: 1.5;
}
</style>
