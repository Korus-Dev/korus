<template>
  <FormDialog
    class="pilot-intro"
    compact
    width="440px"
    :model-value="true"
    :title="$t('pilot.introTitle')"
    @opened="continueButton?.focus()"
    @update:model-value="!$event && emit('close')"
  >
    <p>{{ $t('pilot.intro') }}</p>
    <p>{{ $t('pilot.introRealtime') }}</p>
    <template #footer-left>
      <button class="app-button app-button--tertiary agent-ui-interactive" type="button" @click="emit('choose', 'disable')">
        {{ $t('pilot.disable') }}
      </button>
    </template>
    <template #footer>
      <button class="app-button app-button--secondary agent-ui-interactive" data-variant="primary" type="button" @click="emit('choose', 'realtime')">
        {{ $t('pilot.realtime') }}
      </button>
      <button ref="continueButton" class="app-button app-button--primary agent-ui-interactive" data-variant="primary" data-appearance="solid" type="button" @click="emit('choose', 'continue')">
        {{ $t('common.continue') }}
      </button>
    </template>
  </FormDialog>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import FormDialog from '../shared/dialog/FormDialog.vue';

const emit = defineEmits<{
  choose: [choice: 'disable' | 'realtime' | 'continue'];
  close: [];
}>();
const continueButton = ref<HTMLButtonElement>();
</script>

<style scoped>
p {
  margin: 0;
  color: var(--color-text);
  font-size: var(--font-size-14);
  line-height: var(--line-height-20);
}

p + p {
  margin-top: var(--space-4);
  color: var(--color-text-muted);
}
</style>
