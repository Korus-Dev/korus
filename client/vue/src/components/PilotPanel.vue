<template>
  <section class="pilot">
    <header>
      <SparklesIcon aria-hidden="true" />
      <strong>{{ $t('pilot.title') }}</strong>
      <span>{{ shortcut ? 'Ctrl Shift Space' : $t('pilot.unavailable') }}</span>
      <button class="app-dialog__icon-button agent-ui-interactive" :aria-label="$t('pilot.close')" @click="emit('close')"><XIcon /></button>
    </header>
    <div class="pilot__entry">
      <div v-if="listening" role="status">{{ transcript.finalText }} {{ transcript.partialText || (isStarting ? $t('pilot.preparing') : isTranscribing ? $t('pilot.transcribing') : $t('pilot.listening')) }}</div>
      <textarea v-else ref="input" v-model="draft" rows="2" maxlength="8000" :aria-label="$t('pilot.ask')"
        :placeholder="$t('pilot.placeholder')" :disabled="running" @keydown.enter="enter" />
      <button class="app-dialog__icon-button agent-ui-interactive" :aria-label="$t('pilot.hold')" :title="buttonDisabled ? buttonTitle : $t('pilot.hold')"
        :disabled="running || (buttonDisabled && !listening)" :aria-pressed="listening" :data-selected="listening ? '' : undefined"
        @pointerdown.left="press" @pointerup="release" @pointercancel="discard" @lostpointercapture="lost"
        @keydown.space.prevent="press" @keyup.space.prevent="release" @blur="lost">
        <MicrophoneIcon />
      </button>
      <button v-if="running || listening" class="app-button app-button--neutral agent-ui-interactive" @click="escape">{{ $t('pilot.cancel') }}</button>
      <button v-else data-variant="primary" data-appearance="solid" class="app-button app-button--primary agent-ui-interactive" :aria-label="$t('pilot.send')" :disabled="!draft.trim()" @click="submit(false)">
        <SendIcon />
      </button>
    </div>
    <div class="pilot__result" role="status">{{ running ? $t('pilot.working') : error || result || $t('pilot.hint') }}</div>
  </section>
</template>

<script setup lang="ts">
import { useComposerVoice } from '@korus-dev/agent-ui-sdk';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { MicrophoneIcon, SendIcon, SparklesIcon, XIcon } from '../shared/icons/app-icons';

const props = defineProps<{
  run: (text: string, dictated: boolean) => Promise<string>;
  cancel: () => void;
  shortcut: boolean;
}>();
const emit = defineEmits<{ close: [] }>();
const input = ref<HTMLTextAreaElement>();
const draft = ref('');
const result = ref('');
const running = ref(false);
let held = false;
let accepting = false;
const voice = useComposerVoice({
  isDisabled: () => running.value,
  isSending: () => running.value,
  onTranscript(text) {
    if (!accepting || !text.trim()) return;
    accepting = false;
    draft.value = [draft.value.trim(), text.trim()].filter(Boolean).join(' ');
    void submit(true);
  },
});
const { isRecording, isStarting, isTranscribing, transcript, error, buttonDisabled, buttonTitle } = voice;
const listening = computed(() => isRecording.value || isStarting.value || isTranscribing.value);

function press(event: PointerEvent | KeyboardEvent) {
  if (held || listening.value || running.value || ('repeat' in event && event.repeat)) return;
  if ('pointerId' in event) (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  held = accepting = true;
  void voice.toggle();
}
function release() {
  if (!held) return;
  held = false;
  if (isStarting.value) discard();
  else if (isRecording.value) void voice.stop();
}
function discard() {
  held = accepting = false;
  void voice.cancel();
}
function lost() { if (held) discard(); }
function escape() {
  if (listening.value) discard();
  else if (running.value) props.cancel();
  else emit('close');
}
function enter(event: KeyboardEvent) {
  if (event.isComposing || event.shiftKey) return;
  event.preventDefault();
  void submit(false);
}
async function submit(dictated: boolean) {
  const text = draft.value.trim();
  if (!text || running.value) return;
  if (text.length > 8000) {
    error.value = 'Shorten the request to 8,000 characters.';
    return;
  }
  error.value = null;
  running.value = true;
  draft.value = '';
  try { result.value = await props.run(text, dictated); }
  finally {
    running.value = false;
    await nextTick();
    input.value?.focus();
  }
}
function keydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.isComposing || event.repeat) return;
  event.preventDefault();
  escape();
}
onMounted(() => {
  window.addEventListener('keydown', keydown);
  window.addEventListener('blur', lost);
  input.value?.focus();
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', keydown);
  window.removeEventListener('blur', lost);
  accepting = false;
  voice.dispose();
  if (running.value) props.cancel();
});
</script>

<style scoped>
.pilot {
  box-sizing: border-box;
  height: 100vh;
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr);
  gap: var(--space-6);
  padding: var(--space-6) var(--space-8);
  color: var(--color-text);
  background: var(--color-surface);
}
header, .pilot__entry { display: flex; align-items: center; gap: var(--space-4); }
header { -webkit-app-region: drag; }
button.app-dialog__icon-button { width: var(--space-16); height: var(--space-16); }
header span { margin-left: auto; }
button { -webkit-app-region: no-drag; display: grid; place-items: center; padding: var(--space-3); border-radius: var(--radius-md); }
svg { width: 18px; height: 18px; }
.pilot__entry {
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface-lowest);
}
textarea, .pilot__entry div {
  flex: 1;
  min-width: 0;
  max-height: 44px;
  overflow: auto;
  background: transparent;
  border: 0;
  outline: none;
  resize: none;
  color: inherit;
  font: inherit;
  line-height: var(--line-height-20);
}
header span, .pilot__result { color: var(--color-text-muted); font-size: var(--font-size-12); }
.pilot__result { line-height: var(--line-height-18); white-space: pre-line; overflow: auto; overflow-wrap: anywhere; }
</style>
