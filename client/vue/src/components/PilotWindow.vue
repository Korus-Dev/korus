<template>
  <PilotPanel :subscribe="api.onPilotRealtime" :realtime="realtime ? api.pilotRealtime : undefined" :run="run" :speak="api.pilotSpeak" :cancel="cancel" :shortcut="shortcut"
    @expand="api.pilotExpand" @close="close" />
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { appApi } from '../platform-api';
import { applyAppTheme } from '../theme/apply-theme';
import PilotPanel from './PilotPanel.vue';

const api = appApi!;
const shortcut = ref(false);
const query = new URLSearchParams(location.search);
const realtime = query.get('realtime') === '1';
document.title = 'Pilot';
void api.getSnapshot().then(snapshot => applyAppTheme(snapshot.theme));
void api.pilotShortcut().then(value => { shortcut.value = value; });
const channel = new BroadcastChannel(query.get('channel')!);
function run(text: string, turn?: number) {
  return new Promise<string | null>((resolve, reject) => {
    function receive({ data }: MessageEvent) {
      if (realtime && data?.turn !== turn) return;
      channel.removeEventListener('message', receive);
      if (data?.error) reject(new Error(data.error));
      else resolve(realtime ? data.result : data);
    }
    channel.addEventListener('message', receive);
    channel.postMessage(realtime ? { type: 'realtime', turn } : text);
  });
}
function cancel() { channel.postMessage(null); }
function close() { window.close(); }
</script>
