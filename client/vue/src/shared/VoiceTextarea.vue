<template>
  <div ref="field" tabindex="-1" class="voice-textarea" :class="{ 'voice-textarea--inline': inline }" :style="fieldStyle" @keydown.esc="cancelDictation">
    <ComposerVoiceField
      v-if="voiceVisible && busy"
      class="voice-textarea__voice-field"
      :recording="voiceRecording"
      :starting="voiceStarting"
      :transcript="voiceTranscript"
      :before="voiceBefore"
      :after="voiceAfter"
    />
    <textarea
      v-else
      class="app-field"
      :id="id"
      ref="textarea"
      :value="modelValue"
      :aria-label="label"
      :disabled="disabled"
      :placeholder="placeholder"
      :rows="rows"
      :maxlength="maxlength"
      @blur="rememberSelection"
      @click="rememberSelection"
      @input="updateValue"
      @keyup="rememberSelection"
      @select="rememberSelection"
    />
    <ComposerVoiceButton
      v-if="voiceVisible"
      class="voice-textarea__voice-button"
      :disabled="voiceButtonDisabled"
      :label="voiceButtonLabel"
      :recording="voiceRecording"
      :title="voiceButtonTitle"
      @toggle="toggleDictation"
    />
  </div>
</template>

<script setup lang="ts">
import {
  ComposerVoiceButton,
  ComposerVoiceField,
  getNativeRendererApi,
  useComposerVoice,
} from '@korus-dev/agent-ui-sdk';
import { computed, onBeforeUnmount, ref, watch } from 'vue';

const props = withDefaults(defineProps<{
  active?: boolean;
  disabled?: boolean;
  id?: string;
  label: string;
  modelValue: string;
  inline?: boolean;
  maxlength?: number;
  placeholder?: string;
  rows?: number;
}>(), {
  active: true,
  disabled: false,
  id: undefined,
  placeholder: '',
  rows: 5,
});

const emit = defineEmits<{
  'busy-change': [busy: boolean];
  'update:modelValue': [value: string];
}>();

const field = ref<HTMLDivElement | null>(null);
const textarea = ref<HTMLTextAreaElement | null>(null);
const selectionStart = ref(props.modelValue.length);
const selectionEnd = ref(props.modelValue.length);
const voiceVisible = computed(() => getNativeRendererApi()?.capabilities.transcription === true);
const voiceController = useComposerVoice({
  isDisabled: () => props.disabled || !props.active,
  isSending: () => false,
  onTranscript: insertTranscript,
});
const voiceButtonDisabled = computed(() => voiceController.buttonDisabled.value);
const voiceButtonLabel = computed(() => voiceController.buttonLabel.value);
const voiceButtonTitle = computed(() => voiceController.buttonTitle.value);
const voiceRecording = computed(() => voiceController.isRecording.value);
const voiceTranscribing = computed(() => voiceController.isTranscribing.value);
const voiceStarting = computed(() => voiceController.isStarting.value);
const voiceTranscript = computed(() => voiceController.transcript.value);
const busy = computed(() => voiceStarting.value || voiceRecording.value || voiceTranscribing.value);
const voiceBefore = computed(() => {
  const text = props.modelValue.slice(0, selectionStart.value);
  return text && !/\s$/u.test(text) ? `${text} ` : text;
});
const voiceAfter = computed(() => {
  const text = props.modelValue.slice(selectionEnd.value);
  return text && !/^\s/u.test(text) ? ` ${text}` : text;
});
const fieldStyle = computed(() => props.inline ? undefined : { minHeight: `${Math.max(2, props.rows) * 20 + 24}px` });

defineExpose({ focus: () => textarea.value?.focus() });

watch(busy, (value) => emit('busy-change', value));
watch(busy, (value) => {
  if (value || !props.active) return;
  if (field.value?.contains(document.activeElement)) textarea.value?.focus();
  textarea.value?.setSelectionRange(selectionStart.value, selectionEnd.value);
}, { flush: 'post' });
watch(() => props.active, (active) => {
  if (!active) void voiceController.cancel();
}, { flush: 'sync' });

onBeforeUnmount(() => voiceController.dispose());

function toggleDictation(): void {
  // The mic button becomes disabled during startup and transcription. Keep Escape
  // on the stable wrapper until the user moves focus or the textarea remounts.
  field.value?.focus({ preventScroll: true });
  void voiceController.toggle();
}

function cancelDictation(event: KeyboardEvent): void {
  if (!busy.value) return;
  event.preventDefault();
  event.stopPropagation();
  void voiceController.cancel();
}

function updateValue(event: Event): void {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value);
  rememberSelection();
}

function rememberSelection(): void {
  if (!textarea.value) return;
  selectionStart.value = textarea.value.selectionStart;
  selectionEnd.value = textarea.value.selectionEnd;
}

function insertTranscript(value: string): void {
  const transcript = value.trim();
  if (!transcript) return;
  const start = Math.min(selectionStart.value, props.modelValue.length);
  const end = Math.min(Math.max(selectionEnd.value, start), props.modelValue.length);
  const before = props.modelValue.slice(0, start);
  const after = props.modelValue.slice(end);
  const prefix = before && !/\s$/u.test(before) ? ' ' : '';
  const suffix = after && !/^\s/u.test(after) ? ' ' : '';
  const available = props.maxlength === undefined ? Infinity : Math.max(0, props.maxlength - before.length - after.length);
  // maxlength counts UTF-16 units. Drop a split surrogate and preserve the
  // selection if only the leading separator would fit.
  const insertion = `${prefix}${transcript}${suffix}`.slice(0, available).replace(/[\uD800-\uDBFF]$/u, '');
  if (!insertion.trim()) return;
  const caret = before.length + insertion.length;
  emit('update:modelValue', `${before}${insertion}${after}`);
  selectionStart.value = caret;
  selectionEnd.value = caret;
}
</script>

<style scoped>
.voice-textarea {
  position: relative;
  min-width: 0;
}

.voice-textarea textarea {
  width: 100%;
  min-height: inherit;
  display: block;
  padding: var(--space-10) var(--space-24) var(--space-10) var(--space-12);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  color: var(--color-text);
  background: var(--color-surface);
  font: inherit;
  line-height: var(--line-height-20);
  resize: vertical;
  transition: border-color 120ms ease;
}

.voice-textarea textarea:hover:not(:disabled, :focus) {
  border-color: var(--color-border-strong);
}

.voice-textarea textarea:disabled {
  color: var(--color-text-muted);
  background: var(--color-surface-low);
  cursor: not-allowed;
}

.voice-textarea__voice-field {
  min-height: inherit;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.voice-textarea__voice-button {
  position: absolute;
  right: var(--space-8);
  bottom: var(--space-8);
}

.voice-textarea--inline {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.voice-textarea--inline textarea,
.voice-textarea--inline .voice-textarea__voice-field {
  min-width: 0;
  flex: 1;
}

.voice-textarea--inline .voice-textarea__voice-button {
  position: static;
  flex-shrink: 0;
}
</style>
