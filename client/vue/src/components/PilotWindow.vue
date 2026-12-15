<template>
  <PilotPanel :run="run" :speak="api.pilotSpeak" :cancel="cancel" :shortcut="shortcut"
    @expand="api.pilotExpand" @close="close" />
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
function run(text: string) {
  return new Promise<string>(resolve => {
    channel.onmessage = ({ data }) => {
      if (typeof data === 'string') resolve(data);
    };
    channel.postMessage(text);
  });
}
function cancel() { channel.postMessage(null); }
function close() { window.close(); }
</script>
