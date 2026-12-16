<template>
  <p v-if="loadError || saveError" role="alert">{{ loadError || saveError }}</p>
  <FormSection v-if="settings">
    <slot name="before" :settings="settings" :busy="busy" :save="save" />
    <FormRow :description="keyDescription" :title="$t('dictation.apiKey')">
      <template #control>
        <InputObfuscated class="speech-key" v-model="apiKey" @blur="commitApiKey" @commit="commitApiKey" :show-label="$t('dictation.showKey')" :hide-label="$t('dictation.hideKey')" :aria-label="$t('dictation.apiKey')" :placeholder="$t('dictation.enter')" :disabled="!keyLoaded || !settings.secureStorageAvailable" />
      </template>
    </FormRow>
    <slot :settings="settings" :busy="busy" :save="save" />
    <p v-if="!settings.secureStorageAvailable" role="status">{{ $t('dictation.locked') }}</p>
  </FormSection>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { DictationSettings, DictationSettingsInput } from '@workspace/core/dictation';
import { useDebouncedSave } from '../shared/use-debounced-save';
import { appApi } from '../platform-api';
import FormSection from '../shared/form/FormSection.vue';
import FormRow from '../shared/form/FormRow.vue';
import InputObfuscated from '../shared/form/InputObfuscated.vue';

const props = defineProps<{ keyDescription?: string; loadFailure: string; saveFailure: string }>();
type Preference = keyof Omit<DictationSettingsInput, 'apiKey'>;
type Controls = { settings: DictationSettings; busy: boolean; save: (preference: Preference, value: unknown) => Promise<void> };
defineSlots<{ before?(controls: Controls): unknown; default(controls: Controls): unknown }>();
const settings = ref<DictationSettings>();
const apiKey = ref('');
const keyLoaded = ref(false);
let savedKey = '';
let disposed = false;
const loadError = ref('');
const { schedule, flush, saving: busy, error: saveError } = useDebouncedSave(async (input: DictationSettingsInput) => {
  try {
    if (!appApi?.updateDictationSettings) throw new Error('Unavailable');
    settings.value = await appApi.updateDictationSettings(input);
    if (input.apiKey !== undefined) savedKey = input.apiKey ?? '';
  } catch { throw new Error(props.saveFailure); }
});
onMounted(async () => {
  try {
    if (!appApi?.getDictationSettings) throw new Error('Unavailable');
    settings.value = await appApi.getDictationSettings();
    if (settings.value.hasApiKey && !appApi.getDictationApiKey) throw new Error('Unavailable');
    const key = settings.value.hasApiKey ? await appApi.getDictationApiKey!() : null;
    if (disposed) return;
    savedKey = key ?? '';
    apiKey.value = savedKey;
    keyLoaded.value = true;
  } catch { if (!disposed) loadError.value = props.loadFailure; }
});
async function save(preference: Preference, value: unknown): Promise<void> {
  if (preference === 'engine' ? value !== 'apple' && value !== 'openai' : typeof value !== 'boolean') return;
  if (busy.value && !await flush()) return;
  schedule({ [preference]: value });
  await flush();
}
function commitApiKey(): void {
  if (!keyLoaded.value || apiKey.value.trim() === savedKey) return;
  schedule({ apiKey: apiKey.value.trim() || null });
  void flush();
}
onBeforeUnmount(() => { disposed = true; commitApiKey(); });
</script>

<style scoped>
.speech-key {
  width: 260px;
  max-width: 100%;
}
</style>
