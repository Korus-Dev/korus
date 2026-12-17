<template>
  <el-tooltip v-if="activeLabel" :content="activeLabel" :trigger="['hover', 'focus']" placement="right" :show-after="300" popper-class="team-rail-lock-tooltip">
    <button
      type="button"
      class="team-rail__lock team-rail__lock--active agent-ui-interactive"
      :aria-label="activeLabel.replace(/\s+/g, ' ')"
      @click="turnBackOn"
    >
      <LockOpenIcon aria-hidden="true" />
    </button>
  </el-tooltip>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue';
import { translate } from '../i18n';
import { LockOpenIcon } from '../shared/icons/app-icons';
import { computerUseLockKey, formatClock, isHoldActive } from './computer-use-lock';

const lock = inject(computerUseLockKey, undefined);
const activeLabel = computed(() => {
  const state = lock?.state.value;
  if (!state?.visible || !isHoldActive(state.hold, Date.now())) return undefined;
  return state.hold.until === null
    ? translate('surface.computerUseLock.activeIndefinitely')
    : translate('surface.computerUseLock.activeUntil', { time: formatClock(state.hold.until) });
});

function turnBackOn(): void {
  void lock?.setHold(false);
}
</script>

<style scoped>
.team-rail__lock {
  width: var(--team-rail-button-size);
  height: var(--team-rail-button-size);
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: var(--radius-lg);
  --agent-ui-state-rest-foreground: var(--color-warning);
  --agent-ui-state-hover-foreground: var(--color-warning);
}

.team-rail__lock svg {
  width: var(--icon-xl);
  height: var(--icon-xl);
  /* The lock glyph is taller than it is wide, so it reads narrower than the other rail icons. */
  transform: scaleX(1.12);
}
</style>

<style>
/* The tooltip is teleported out of the rail, so it needs its own rule: the message carries its own line break. */
.el-popper.team-rail-lock-tooltip {
  white-space: pre-line;
}
</style>
