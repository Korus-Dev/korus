<template>
  <PilotPanel :run="run" :cancel="cancel" :shortcut="shortcut" @close="close" />
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { appApi } from '../platform-api';
import { applyAppTheme } from '../theme/apply-theme';
import PilotPanel from './PilotPanel.vue';

const api = appApi!;
const shortcut = ref(false);
document.title = 'Pilot';
void api.getSnapshot().then(snapshot => applyAppTheme(snapshot.theme));
void api.pilotShortcut().then(value => { shortcut.value = value; });
const channel = new BroadcastChannel(new URLSearchParams(location.search).get('channel')!);
function run(text: string, dictated: boolean) {
  return new Promise<string>(resolve => {
    channel.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      resolve(data);
      void api.pilotSpeak(data, dictated).catch(() => undefined);
    };
    channel.postMessage(text);
  });
}
function cancel() { channel.postMessage(null); }
function close() { window.close(); }
window.addEventListener('pagehide', () => channel.close(), { once: true });
</script>
