<template>
  <SettingsPanelFrame :title="$t('dictation.title')" title-id="settings-dictation-title">
    <template #banner>
      <SettingsIntro kind="dictation" :title="$t('dictation.introTitle')" :description="$t('dictation.introDescription')" />
    </template>
    <SettingsSpeechForm
      :key-provider="settings => settings.engine === 'apple' ? null : settings.engine"
      :key-description="$t('dictation.sharedKey')"
      :load-failure="$t('dictation.unavailable')"
      :save-failure="$t('dictation.failed')">
      <template #before="{ settings, busy, save }">
        <FormRow :title="$t('dictation.engine')">
          <template #control>
            <el-select class="settings-dictation__control" :model-value="settings.engine" :aria-label="$t('dictation.engine')" :disabled="busy" @update:model-value="save('engine', $event)">
              <el-option class="agent-ui-interactive" v-if="settings.appleAvailable" value="apple" :label="$t('dictation.apple')" />
              <el-option class="agent-ui-interactive" value="openai" :label="$t('dictation.openai')" />
              <el-option class="agent-ui-interactive" value="gemini" :label="$t('dictation.gemini')" />
            </el-select>
          </template>
        </FormRow>
      </template>
      <template #default="{ settings, busy, save }">
        <FormRow v-if="settings.engine !== 'apple'" :title="$t('dictation.live')">
          <template #control>
            <el-switch :model-value="!!settings[livePreference(settings.engine)]" :aria-label="$t('dictation.live')" :disabled="busy" @update:model-value="save(livePreference(settings.engine), $event)" />
          </template>
        </FormRow>
      </template>
    </SettingsSpeechForm>
  </SettingsPanelFrame>
</template>

<script setup lang="ts">
import SettingsPanelFrame from './SettingsPanelFrame.vue';
import SettingsIntro from './SettingsIntro.vue';
import SettingsSpeechForm from './SettingsSpeechForm.vue';
import FormRow from '../shared/form/FormRow.vue';

function livePreference(engine: string) {
  return engine === 'gemini' ? 'geminiLiveTranscription' : 'openaiLiveTranscription';
}
</script>

<style scoped>
.settings-dictation__control {
  width: 260px;
  max-width: 100%;
}
</style>
