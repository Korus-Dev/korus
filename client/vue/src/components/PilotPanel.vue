<template>
  <section ref="panel" class="pilot" :data-phase="phase">
    <button type="button" class="capsule" :aria-label="$t('pilot.stop')" :title="stopTitle" @click="close">
      <svg v-if="phase === 'processing'" class="orbit" viewBox="0 0 148 44" aria-hidden="true">
        <rect x="4" y="4" width="140" height="36" rx="18" pathLength="100" />
        <rect x="4" y="4" width="140" height="36" rx="18" pathLength="100" />
      </svg>
      <span class="wave" aria-hidden="true">
        <i v-for="(bar, index) in bars" :key="index" :style="bar" />
      </span>
      <ProductMarkIcon class="mark" aria-hidden="true" />
      <span class="stop" aria-hidden="true" />
      <span class="wave mirror" aria-hidden="true">
        <i v-for="(bar, index) in bars" :key="index" :style="bar" />
      </span>
    </button>
    <span class="status" role="status">{{ $t('pilot.' + phase) }}</span>
    <output v-if="caption" @mouseenter="pauseCaption" @mouseleave="resumeCaption">{{ caption }}</output>
  </section>
</template>

<script setup lang="ts">
import { pilotSpeech } from './pilot-speech';
import { useComposerVoice, useHostCapabilities } from '@korus-dev/agent-ui-sdk';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { translate } from '../i18n';
import { ProductMarkIcon } from '../shared/icons/app-icons';

const props = defineProps<{
  run: (text: string) => Promise<string>;
  speak: (reply: string) => Promise<boolean>;
  cancel: () => void;
  shortcut: boolean;
}>();
const emit = defineEmits<{ close: []; expand: [height: number] }>();
const phase = ref<'preparing' | 'listening' | 'processing' | 'speaking' | 'error'>('preparing');
const panel = ref<HTMLElement>();
const caption = ref('');
let observer: ResizeObserver | undefined;
const stopTitle = computed(() => translate('pilot.stop') + (props.shortcut ? ' · Ctrl Shift Space' : ' · Esc'));
const levels = ref(Array<number>(12).fill(0));
const bars = computed(() => levels.value.map((level, i) => ({
  height: Math.max(2, Math.min(23, Math.sqrt(level) * (22 + 14 * Math.sin(Math.PI * i / 11)))) + 'px',
  animationDelay: -i * 105 + 'ms',
  opacity: level > 0.015 || i % 4 === 2 ? 1 : 0.18,
})));
let closed = false;
let transcript = '';
let restart: ReturnType<typeof setTimeout> | undefined;
let hideCaption: ReturnType<typeof setTimeout> | undefined;
const native = useHostCapabilities()?.streamingTranscription;
const voice = useComposerVoice({
  streamingTranscription: native && pilotSpeech(native, {
    level: value => { levels.value = [value, ...levels.value.slice(0, -1)]; },
    started: () => show(''),
    ended: () => void finishCommand(),
  }),
  isDisabled: () => closed,
  isSending: () => false,
  onTranscript: text => { transcript = text.trim(); },
});

function fitCaption() {
  if (closed || !panel.value) return;
  emit('expand', caption.value ? panel.value.getBoundingClientRect().height : 0);
}
watch(caption, fitCaption, { flush: 'post' });

function pauseCaption() {
  clearTimeout(hideCaption);
}
function resumeCaption() {
  if (phase.value !== 'error') hideCaption = setTimeout(() => show(''), 7000);
}
function show(text: string) {
  pauseCaption();
  caption.value = text;
  if (text && phase.value !== 'error') {
    hideCaption = setTimeout(() => show(''), Math.min(30000, Math.max(7000, text.length * 60)));
  }
}
function fail(message: string) {
  if (closed) return;
  clearTimeout(restart);
  phase.value = 'error';
  show(message);
}
watch(voice.error, message => { if (message) fail(message); });

async function listen() {
  if (closed) return;
  phase.value = 'preparing';
  levels.value = levels.value.map(() => 0);
  transcript = '';
  if (!native || voice.buttonDisabled.value) return fail(translate('pilot.unavailable'));
  await voice.toggle();
  if (closed || voice.error.value) return;
  if (!voice.isRecording.value) return fail(translate('pilot.unavailable'));
  phase.value = 'listening';
}

async function finishCommand() {
  phase.value = 'processing';
  try {
    await voice.stop();
    if (closed || voice.error.value) return;
    if (/^(?:pilot[, ]+)?stop listening[.!?]?$/i.test(transcript)) return close();
    if (transcript) {
      if (transcript.length > 8000) return fail(translate('pilot.tooLong'));
      const reply = await props.run(transcript);
      if (closed) return;
      phase.value = 'speaking';
      const spoken = await props.speak(reply).catch(() => false);
      if (closed) return;
      if (!spoken) show(reply);
    }
    // Let speaker output decay before re-opening the microphone for a follow-up.
    restart = setTimeout(() => void listen(), 300);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

function shutdown() {
  if (closed) return;
  closed = true;
  observer?.disconnect();
  clearTimeout(restart);
  clearTimeout(hideCaption);
  void voice.cancel();
  if (phase.value === 'processing') props.cancel();
}
function close() {
  shutdown();
  emit('close');
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.repeat) close();
}
onMounted(() => {
  observer = new ResizeObserver(() => { if (caption.value) fitCaption(); });
  observer.observe(panel.value!);
  window.addEventListener('keydown', keydown);
  window.addEventListener('pagehide', shutdown);
  void listen();
});
onBeforeUnmount(() => {
  shutdown();
  window.removeEventListener('keydown', keydown);
  window.removeEventListener('pagehide', shutdown);
  voice.dispose();
});
</script>

<style scoped>
:global(html[data-surface='pilot'] body) { background: transparent; }
.pilot {
  --ink: var(--color-cockpit-background);
  --light: oklch(from var(--ink) 1 0 0);
  --blue: color-mix(in srgb, var(--color-secondary), var(--light) 30%);
  --aqua: color-mix(in srgb, color-mix(in oklch, var(--color-secondary), var(--color-success) 48%), var(--light) 32%);
  --violet: color-mix(in srgb, var(--color-attention), var(--light) 26%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  padding: 10px;
}
.capsule {
  position: relative;
  width: 148px;
  height: 44px;
  border: 1px solid color-mix(in srgb, var(--light) 20%, var(--ink));
  border-radius: var(--radius-full);
  background: linear-gradient(var(--color-device-bezel), var(--ink) 48%, color-mix(in srgb, var(--ink) 70%, var(--color-device-bezel)));
  box-shadow: inset 0 1px 1px color-mix(in srgb, var(--light) 48%, transparent),
    0 5px 12px color-mix(in srgb, var(--ink) 32%, transparent);
  color: var(--light);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  padding: 0;
  cursor: pointer;
}
.mark { width: 22px; height: 21px; fill: currentColor; stroke: none; transition: opacity 130ms; }
.stop { position: absolute; width: 13px; height: 13px; border-radius: 3px; background: currentColor; opacity: 0; transition: opacity 130ms; }
.capsule:is(:hover, :focus-visible) .stop { opacity: 1; }
.capsule:is(:hover, :focus-visible) .mark { opacity: 0; }
.wave { display: flex; align-items: center; gap: 2px; }
.wave i {
  display: block;
  width: 2px;
  border-radius: var(--radius-full);
  color: var(--blue);
  background: currentColor;
  box-shadow: 0 0 5px currentColor;
  transition: height 135ms ease-out, opacity 100ms;
}
.wave i:nth-child(-n+4) { color: var(--violet); }
.wave i:nth-child(n+9) { color: var(--aqua); }
.mirror { transform: scaleX(-1); }
[data-phase='preparing'] .wave i { animation: pulse 900ms ease-in-out infinite alternate; }
[data-phase='speaking'] .wave i { animation: reply 470ms ease-in-out infinite alternate; }
[data-phase='error'] .wave i { color: var(--color-error); }
[data-phase='processing'] .wave { visibility: hidden; }
.orbit { position: absolute; inset: -1px; width: 148px; height: 44px; fill: none; }
.orbit rect {
  stroke: var(--blue);
  stroke-width: 1.4;
  stroke-linecap: round;
  stroke-dasharray: 18 82;
  filter: drop-shadow(0 0 2px var(--blue));
  animation: orbit 1.45s linear infinite;
}
.orbit rect + rect { stroke: var(--violet); animation-delay: -725ms; }
.status { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
output {
  box-sizing: border-box;
  width: max-content;
  max-width: 412px;
  max-height: 320px;
  line-height: 1.45;
  overflow: auto;
  overflow-wrap: anywhere;
  white-space: pre-line;
  padding: var(--space-6) var(--space-8);
  border-radius: var(--radius-xl);
  background: var(--color-text);
  color: var(--color-surface-lowest);
  font-size: var(--font-size-13);
  box-shadow: var(--shadow-content-edge);
}
@keyframes orbit { to { stroke-dashoffset: -100; } }
@keyframes pulse { from { opacity: 0.1; } to { opacity: 0.9; } }
@keyframes reply { from { height: 3px; } to { height: 14px; } }
@media (prefers-reduced-motion: reduce) {
  .wave i, .orbit rect { animation: none !important; transition: none; }
}
</style>
