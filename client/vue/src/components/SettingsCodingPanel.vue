<template>
  <SettingsPanelFrame :title="t('surface.settingsCodingPanel.title')" title-id="settings-coding-title">
    <template #banner>
      <SettingsIntro kind="coding" :title="t('surface.settingsCodingPanel.introTitle')" :description="t('surface.settingsCodingPanel.introDescription')" />
    </template>
    <FormSection :title="t('guest.settingsTitle')" title-id="settings-coding-collaboration-title">
      <FormRow as="div" :title="t('guest.displayName')" :description="t('guest.displayNamePurpose')">
        <template #control>
          <el-input
            :model-value="displayName"
            :aria-label="t('guest.displayName')"
            autocomplete="nickname"
            :maxlength="80"
            @update:model-value="updateDisplayName"
          />
        </template>
      </FormRow>
    </FormSection>
    <p v-if="error" role="alert">{{ error }}</p>
    <SettingsPlanModeSection :settings="settings" :update-settings="updateSettings" />
    <FormSection class="settings-diff" :title="t('surface.settingsCodingPanel.diff')" title-id="settings-coding-diff-title">
      <FormRow :title="t('surface.settingsCodingPanel.defaultView')">
        <template #control>
          <el-select :model-value="settings.defaultDiffView ?? 'diff'" :aria-label="t('surface.settingsCodingPanel.defaultView')"
            @update:model-value="saveDiff({ defaultDiffView: $event })">
            <el-option class="agent-ui-interactive" value="diff" :label="t('surface.diffTreemap.files')" />
            <el-option class="agent-ui-interactive" value="viz" :label="t('surface.settingsCodingPanel.visualization')" />
            <el-option class="agent-ui-interactive" value="map" :label="t('surface.settingsCodingPanel.treemap')" />
          </el-select>
        </template>
      </FormRow>
      <FormRow :title="t('surface.settingsCodingPanel.excludeLockfiles')" :description="t('surface.settingsCodingPanel.excludeLockfilesDescription')">
        <template #control>
          <el-switch :model-value="settings.excludeLockfilesFromDiffs === true" :aria-label="t('surface.settingsCodingPanel.excludeLockfiles')"
            @update:model-value="saveDiff({ excludeLockfilesFromDiffs: $event === true })" />
        </template>
      </FormRow>
      <p v-if="diffError" role="alert">{{ diffError }}</p>
    </FormSection>
    <SettingsDiffVisualizationSection :settings="settings" :update-settings="updateSettings" />
  </SettingsPanelFrame>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppGeneralSettings, UpdateSettingsInput } from '@workspace/core/contracts';
import { useDebouncedSave } from '../shared/use-debounced-save';
import SettingsPanelFrame from './SettingsPanelFrame.vue';
import SettingsIntro from './SettingsIntro.vue';
import SettingsPlanModeSection from './SettingsPlanModeSection.vue';
import SettingsDiffVisualizationSection from './SettingsDiffVisualizationSection.vue';
import FormSection from '../shared/form/FormSection.vue';
import FormRow from '../shared/form/FormRow.vue';

const props = defineProps<{ settings: AppGeneralSettings; updateSettings?: (input: UpdateSettingsInput) => Promise<void> }>();
const { t } = useI18n();
const displayName = ref(props.settings.guestDisplayName ?? '');
const persistedDisplayName = ref(displayName.value.trim());
const { schedule, error } = useDebouncedSave(async (guestDisplayName: string) => {
  if (!props.updateSettings) throw new Error('Settings client unavailable.');
  await props.updateSettings({ general: { guestDisplayName } });
  persistedDisplayName.value = guestDisplayName;
});
function updateDisplayName(value: string) {
  displayName.value = value.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 80);
  schedule(displayName.value.trim());
}
watch(() => props.settings.guestDisplayName, value => {
  const next = value ?? '';
  if (displayName.value.trim() === persistedDisplayName.value) displayName.value = next;
  persistedDisplayName.value = next;
});
const diffError = ref('');
async function saveDiff(general: Pick<AppGeneralSettings, 'defaultDiffView' | 'excludeLockfilesFromDiffs'>) {
  diffError.value = '';
  try {
    await props.updateSettings?.({ general });
  } catch {
    diffError.value = t('surface.settingsCodingPanel.unableToSaveDiffPreference');
  }
}
</script>

<style scoped>
.settings-diff :deep(.el-select) { width: 220px; max-width: 100%; }
</style>
