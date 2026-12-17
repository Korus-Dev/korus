<template>
  <SettingsPanelFrame :title="$t('pilot.title')" title-id="settings-pilot-title">
    <template #banner>
      <SettingsIntro kind="pilot" :title="$t('pilot.settings.introTitle')" :description="$t('pilot.settings.introDescription')" />
    </template>
    <SettingsSpeechForm
      :key-provider="keyProvider"
      :key-description="$t('pilot.settings.sharedKey')"
      :load-failure="$t('pilot.settings.unavailable')"
      :save-failure="$t('pilot.settings.failed')"
    >
      <template #before="{ settings, busy, save }">
        <FormRow :title="$t('pilot.settings.enabled')">
          <template #control>
            <el-switch
              :model-value="enabled(settings)"
              :aria-label="$t('pilot.settings.enabled')"
              :disabled="busy"
              @update:model-value="save('pilotEnabled', $event)"
            />
          </template>
        </FormRow>
        <FormRow v-if="enabled(settings)" class="settings-pilot__voice" :title="$t('pilot.settings.mode')" :description="modeDescription(settings)">
          <template #control>
            <el-select class="settings-pilot__mode" :aria-label="$t('pilot.settings.mode')" :model-value="settings.pilotMode" :disabled="busy" @update:model-value="save('pilotMode', $event)">
              <el-option v-if="settings.appleAvailable" class="agent-ui-interactive" value="apple" :label="$t('pilot.settings.apple')" />
              <el-option class="agent-ui-interactive" value="openai" :label="$t('pilot.settings.openai')" />
              <el-option class="agent-ui-interactive" value="realtime" :label="$t('pilot.settings.realtime')" />
              <el-option class="agent-ui-interactive" value="gemini" :label="$t('pilot.settings.gemini')" />
            </el-select>
          </template>
        </FormRow>
      </template>
    </SettingsSpeechForm>
  </SettingsPanelFrame>
</template>

<script setup lang="ts">
import type { DictationSettings } from '@workspace/core/dictation';
import { windowState } from '../window-state';
import { translate } from '../i18n';
import SettingsIntro from './SettingsIntro.vue';
import SettingsPanelFrame from './SettingsPanelFrame.vue';
import SettingsSpeechForm from './SettingsSpeechForm.vue';
import FormRow from '../shared/form/FormRow.vue';

function enabled(settings: DictationSettings) {
  return windowState.pilotEnabled.value ?? settings.pilotEnabled;
}

function keyProvider(settings: DictationSettings) {
  if (!enabled(settings) || settings.pilotMode === 'apple') return null;
  return settings.pilotMode === 'gemini' ? 'gemini' : 'openai';
}

function modeDescription({ pilotMode }: DictationSettings) {
  if (pilotMode === 'realtime' || pilotMode === 'gemini') {
    return translate('pilot.settings.realtimeDescription', { provider: pilotMode === 'gemini' ? 'Google' : 'OpenAI' });
  }
  const recommendation = translate('pilot.settings.recommendation');
  return pilotMode === 'openai' ? translate('pilot.settings.voiceDescription') + ' ' + recommendation : recommendation;
}
</script>

<style scoped>
.settings-pilot__mode {
  width: 260px;
  max-width: 100%;
}

@media (min-width: 781px) and (max-width: 980px) {
  .settings-pilot__voice {
    gap: var(--space-4);
  }

  .settings-pilot__voice :deep(.form-row__copy) {
    display: contents;
  }

  .settings-pilot__voice :deep(.form-row__control) {
    grid-area: 1 / 2;
  }

  .settings-pilot__voice :deep(.form-row__copy span) {
    grid-column: 1 / -1;
  }
}
</style>
