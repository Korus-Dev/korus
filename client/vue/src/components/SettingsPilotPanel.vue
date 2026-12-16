<template>
  <SettingsPanelFrame :title="$t('pilot.title')" title-id="settings-pilot-title">
    <template #banner>
      <SettingsIntro kind="pilot" :title="$t('pilot.settings.introTitle')" :description="$t('pilot.settings.introDescription')" />
    </template>
    <SettingsSpeechForm
      v-slot="{ settings, busy, save }"
      :key-description="$t('pilot.settings.sharedKey')"
      :load-failure="$t('pilot.settings.unavailable')"
      :save-failure="$t('pilot.settings.failed')"
    >
      <FormRow class="settings-pilot__realtime" :title="$t('pilot.settings.realtime')" :description="$t('pilot.settings.realtimeDescription')">
        <template #control>
          <el-switch
            :model-value="!!settings.pilotRealtime"
            :aria-label="$t('pilot.settings.realtime')"
            :disabled="busy || (!settings.pilotRealtime && (!settings.hasApiKey || !settings.secureStorageAvailable))"
            @update:model-value="save('pilotRealtime', $event)"
          />
        </template>
      </FormRow>
    </SettingsSpeechForm>
  </SettingsPanelFrame>
</template>

<script setup lang="ts">
import SettingsIntro from './SettingsIntro.vue';
import SettingsPanelFrame from './SettingsPanelFrame.vue';
import SettingsSpeechForm from './SettingsSpeechForm.vue';
import FormRow from '../shared/form/FormRow.vue';
</script>

<style scoped>
@media (min-width: 781px) {
  .settings-pilot__realtime {
    grid-template-columns: minmax(0, 1fr) auto;
  }
}
</style>
