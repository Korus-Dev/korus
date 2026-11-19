<template>
  <FormRow
    :title="$t('surface.lockedComputerUse.title')"
    :description="description"
    :error="error"
  >
    <template #control>
      <el-select
        :model-value="mode"
        :disabled="busy"
        :aria-label="$t('surface.lockedComputerUse.title')"
        class="availability-select"
        @update:model-value="selectMode"
      >
        <el-option class="agent-ui-interactive" value="off" :label="$t('surface.lockedComputerUse.off')" />
        <el-option class="agent-ui-interactive" value="onDemand" :label="$t('surface.lockedComputerUse.onDemand')" />
        <el-option class="agent-ui-interactive" value="always" :label="$t('surface.lockedComputerUse.always')" />
        <el-option class="agent-ui-interactive" value="authorized" :label="$t('surface.lockedComputerUse.authorized')" :disabled="!status?.supported" />
      </el-select>
      <el-button
        v-if="status?.installed"
        class="agent-ui-interactive"
        :disabled="busy"
        :aria-label="$t('surface.lockedComputerUse.removeLabel')"
        @click="change('remove')"
      >{{ $t('surface.lockedComputerUse.remove') }}</el-button>
    </template>
  </FormRow>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ComputerUseLockPrevention } from '@workspace/core/contracts';
import type { LockedComputerUseAction, LockedComputerUseStatus } from '@workspace/core/locked-computer-use';
import { appApi } from '../platform-api';
import FormRow from '../shared/form/FormRow.vue';
import { translate } from '../i18n';

type Mode = ComputerUseLockPrevention | 'authorized';
const descriptions = {
  off: 'surface.lockedComputerUse.offDescription',
  onDemand: 'surface.lockedComputerUse.onDemandDescription',
  always: 'surface.lockedComputerUse.alwaysDescription',
  authorized: 'surface.lockedComputerUse.authorizedDescription',
} as const;
const props = defineProps<{ lockPrevention: ComputerUseLockPrevention; saveLockPrevention: (value: ComputerUseLockPrevention) => Promise<void> }>();
const lockPrevention = ref(props.lockPrevention);
watch(() => props.lockPrevention, value => { lockPrevention.value = value; });
const status = ref<LockedComputerUseStatus>();
const busy = ref(false);
const error = ref<string | null>(null);
const mode = computed<Mode>(() => status.value?.enabled ? 'authorized' : lockPrevention.value);
const description = computed(() => translate(descriptions[mode.value]));
let mounted = true;

async function control(action: LockedComputerUseAction): Promise<LockedComputerUseStatus | undefined> {
  const result = await appApi?.lockedComputerUse?.(action);
  if (mounted && result) status.value = result;
  return result;
}
async function perform(operation: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try { await operation(); }
  catch (reason) { if (mounted) error.value = reason instanceof Error ? reason.message : String(reason); }
  finally { if (mounted) busy.value = false; }
}
async function selectMode(value: Mode): Promise<void> {
  if (value === mode.value) return;
  await perform(async () => {
    const wasAuthorized = status.value?.enabled === true;
    if (value === 'authorized') {
      if (!status.value?.accessibilityTrusted) {
        await control('permission');
        error.value = translate('surface.lockedComputerUse.permissionRequired');
        return;
      }
      if (!(await control('enable'))?.enabled) return;
    } else if (wasAuthorized) await control('disable');
    const prevention = value === 'authorized' ? 'off' : value;
    try {
      await props.saveLockPrevention(prevention);
      if (mounted) lockPrevention.value = prevention;
    } catch (reason) {
      // Failed persistence must not leave newly authorized access enabled.
      if (value === 'authorized' && !wasAuthorized) await control('disable');
      throw reason;
    }
  });
}
async function change(action: LockedComputerUseAction): Promise<void> {
  await perform(async () => { await control(action); });
}
function refresh(): void { if (appApi?.lockedComputerUse) void change('status'); }
onMounted(() => { refresh(); window.addEventListener('focus', refresh); });
onBeforeUnmount(() => { mounted = false; window.removeEventListener('focus', refresh); });
</script>

<style scoped>
.availability-select { width: 240px; }
</style>
