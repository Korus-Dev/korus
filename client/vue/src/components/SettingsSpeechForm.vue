<template>
  <p v-if="loadError || saveError" role="alert">{{ loadError || saveError }}</p>
  <FormSection v-if="settings">
    <slot name="before" :settings="settings" :busy="busy" :save="save" />
    <FormRow v-if="keyVisible" :description="keyDescription" :title="$t('dictation.apiKey')">
      <template #control>
        <InputObfuscated class="speech-key" v-model="apiKey" @blur="commitApiKey" @commit="commitApiKey" :show-label="$t('dictation.showKey')" :hide-label="$t('dictation.hideKey')" :aria-label="$t('dictation.apiKey')" :placeholder="$t('dictation.enter')" :disabled="!keyLoaded || !settings.secureStorageAvailable" />
      </template>
    </FormRow>
    <slot :settings="settings" :busy="busy" :save="save" />
    <p v-if="keyVisible && !settings.secureStorageAvailable" role="status">{{ $t('dictation.locked') }}</p>
  </FormSection>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { DictationSettings, DictationSettingsInput } from '@workspace/core/dictation';
import { useDebouncedSave } from '../shared/use-debounced-save';
import { translate } from '../i18n';
import { appApi } from '../platform-api';
import FormSection from '../shared/form/FormSection.vue';
import FormRow from '../shared/form/FormRow.vue';
import InputObfuscated from '../shared/form/InputObfuscated.vue';

const props = defineProps<{ showKey?: (settings: DictationSettings) => boolean; keyDescription?: string; loadFailure: string; saveFailure: string }>();
type Preference = keyof Omit<DictationSettingsInput, 'apiKey'>;
type Controls = { settings: DictationSettings; busy: boolean; save: (preference: Preference, value: unknown) => Promise<void> };
defineSlots<{ before?(controls: Controls): unknown; default?(controls: Controls): unknown }>();
const settings = ref<DictationSettings>();
const keyVisible = computed(() => !!settings.value && (props.showKey?.(settings.value) ?? true));
const apiKey = ref('');
const keyLoaded = ref(false);
let savedKey = '';
let disposed = false;
const loadError = ref('');
const { schedule, flush, saving: busy, error: saveError } = useDebouncedSave(async (input: DictationSettingsInput) => {
  try {
    if (!appApi?.updateDictationSettings) throw new Error('Unavailable');
    settings.value = await appApi.updateDictationSettings(input);
    if (input.apiKey !== undefined) {
      savedKey = input.apiKey ?? '';
      loadError.value = '';
    }
  } catch { throw new Error(props.saveFailure); }
});
onMounted(async () => {
  try {
    if (!appApi?.getDictationSettings) throw new Error('Unavailable');
    settings.value = await appApi.getDictationSettings();
  } catch { if (!disposed) loadError.value = props.loadFailure; }
});
watch(keyVisible, async (visible, _, onCleanup) => {
  let stale = false;
  onCleanup(() => { stale = true; });
  keyLoaded.value = false;
  apiKey.value = savedKey = '';
  loadError.value = '';
  if (!visible || !settings.value?.secureStorageAvailable) return;
  try {
    if (settings.value.hasApiKey && !appApi?.getDictationApiKey) throw new Error('Unavailable');
    const key = settings.value.hasApiKey ? await appApi!.getDictationApiKey!() : null;
    if (stale) return;
    apiKey.value = savedKey = key ?? '';
    keyLoaded.value = true;
  } catch {
    if (stale) return;
    // Empty input still matches savedKey, so blur cannot erase unreadable bytes.
    keyLoaded.value = true;
    loadError.value = translate('dictation.replaceKey');
  }
});
async function save(preference: Preference, value: unknown): Promise<void> {
  if (preference === 'pilotMode') {
    if (value !== 'apple' && value !== 'openai' && value !== 'realtime') return;
  } else if (preference === 'engine' ? value !== 'apple' && value !== 'openai' : typeof value !== 'boolean') return;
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
