<template>
  <span class="agent-mention--menu">
    <RobotFaceIcon class="agent-mention__icon" aria-hidden="true" />
    <strong class="agent-mention__label">{{ label }}</strong>
  </span>
</template>

<script setup lang="ts">
import { RobotFaceIcon } from '../shared/icons/app-icons';

defineProps<{ label: string }>();
</script>

<style scoped>
.agent-mention--menu {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  width: 100%;
  gap: var(--space-8);
}

.agent-mention__icon {
  width: var(--icon-md);
  height: var(--icon-md);
  flex: 0 0 var(--icon-md);
}

.agent-mention__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
