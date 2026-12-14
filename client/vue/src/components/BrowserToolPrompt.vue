<template>
  <ApprovalCard
    class="browser-tool-prompt"
    role="status"
    :summary="t('surface.webMcp.question', { origin: prompt.origin })"
    :description="t('surface.webMcp.hint')"
    :actions="actions"
    :disabled="deciding"
    @decide="decide"
  />
</template>

<script lang="ts">
import type { InjectionKey } from 'vue';
import type { WebMcpDecision, WebMcpPrompt } from '@workspace/core/browser-contracts';

export const browserToolPromptsKey: InjectionKey<ReadonlyMap<string, WebMcpPrompt>> = Symbol('browserToolPrompts');
</script>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElMessage } from 'element-plus';
import { ApprovalCard } from '@korus-dev/agent-ui-sdk';
import { appApi } from '../platform-api';

const props = defineProps<{ prompt: WebMcpPrompt }>();
const { t } = useI18n();
const deciding = ref(false);
const actions = computed(() => [
  { id: 'site', label: t('surface.webMcp.site'), primary: true },
  { id: 'all', label: t('surface.webMcp.all') },
  { id: 'deny', label: t('surface.webMcp.deny') },
] as const);

async function decide(decision: WebMcpDecision) {
  if (deciding.value || !appApi) return;
  deciding.value = true;
  try {
    await appApi.browserResolveToolPermission(props.prompt.id, decision);
  } catch (error) {
    deciding.value = false;
    ElMessage.error(error instanceof Error ? error.message : String(error));
  }
}
</script>
