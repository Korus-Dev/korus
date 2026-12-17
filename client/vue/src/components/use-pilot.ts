import { onBeforeUnmount, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { translate } from '../i18n';
import { appMessageBox } from '../shared/dialog/message-box';
import { windowState } from '../window-state';
import { appApi } from '../platform-api';
import { PilotSession, type PilotHost } from './pilot-session';

// Each child gets an unguessable same-origin channel. Only its owner has the
// session and navigation context. The IPC settles when the child closes.
export function usePilot(host: Omit<PilotHost, 'interpret' | 'cancel' | 'models'>, openSettings: () => void) {
  let prompting = false;
  let active: PilotSession | undefined;
  onBeforeUnmount(() => active?.cancel());
  const pilotIntroVisible = ref(false);
  async function choosePilotIntro(choice: 'disable' | 'realtime' | 'continue') {
    if (!pilotIntroVisible.value || prompting) return;
    pilotIntroVisible.value = false;
    prompting = true;
    try {
      if (!appApi?.updateDictationSettings) throw new Error('Unavailable');
      await appApi.updateDictationSettings({ pilotIntroSeen: true, ...(choice === 'disable' && { pilotEnabled: false }) });
    } catch {
      ElMessage.error(translate('pilot.settings.failed'));
      return;
    } finally {
      prompting = false;
    }
    if (choice === 'realtime') openSettings();
    if (choice === 'continue') await openPilot();
  }

  async function openPilot() {
    const api = appApi;
    if (!api || prompting || pilotIntroVisible.value || windowState.pilotEnabled.value === false) return;
    const channel = new BroadcastChannel(crypto.randomUUID());
    const session = new PilotSession({
      ...host, interpret: api.pilotInterpret, cancel: api.pilotCancel, models: api.listProviderModels,
    });
    channel.onmessage = async ({ data }) => {
      if (data === null) return session.cancel();
      if (data?.type === 'realtime' && Number.isSafeInteger(data.turn)) {
        let stop = false;
        let error: string | undefined;
        const result = await session.run('', async (_id, context) => {
          try {
            const calls = await api.pilotRealtimeInterpret(data.turn, context);
            stop = calls === null;
            if (stop) session.cancel();
            return calls ?? [];
          } catch {
            error = 'Realtime could not interpret this command. Reopen Pilot to try again.';
            return [];
          }
        });
        if (active === session) channel.postMessage({ turn: data.turn, error, result: stop ? null : result });
        return;
      }
      if (typeof data !== 'string' || !data.trim() || data.length > 8000) return;
      const result = await session.run(data);
      if (active === session) channel.postMessage(result);
    };
    active ??= session;
    try {
      const result = await api.pilotOpen(channel.name);
      if (!result || prompting) return;
      if (result === 'introduction') {
        pilotIntroVisible.value = true;
        return;
      }
      prompting = true;
      try {
        const key = result === 'missing-gemini-key' ? translate('pilot.settings.geminiKey') : translate('dictation.apiKey');
        await appMessageBox.confirm(translate('pilot.missingKey', { key }), translate('pilot.title'), {
          confirmButtonText: translate('pilot.enterKey'),
          cancelButtonText: translate('pilot.disable'),
          distinguishCancelAndClose: true,
        });
        openSettings();
      } catch (action) {
        if (action === 'cancel') {
          if (!api.updateDictationSettings) throw new Error('Unavailable');
          await api.updateDictationSettings({ pilotEnabled: false });
        }
      } finally {
        prompting = false;
      }
    } catch {
      ElMessage.error(translate('pilot.settings.unavailable'));
    } finally {
      if (active === session) active = undefined;
      session.cancel();
      channel.close();
    }
  }
  return { openPilot, pilotIntroVisible, choosePilotIntro };
}
