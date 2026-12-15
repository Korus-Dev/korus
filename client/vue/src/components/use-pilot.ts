import { onBeforeUnmount } from 'vue';
import { appApi } from '../platform-api';
import { PilotSession, type PilotHost } from './pilot-session';

// Each child gets an unguessable same-origin channel. Only its owner has the
// session and navigation context. The IPC settles when the child closes.
export function usePilot(host: Omit<PilotHost, 'interpret' | 'cancel' | 'models'>) {
  let active: PilotSession | undefined;
  onBeforeUnmount(() => active?.cancel());
  return async function openPilot() {
    const api = appApi;
    if (!api) return;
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
            return calls ?? [];
          } catch {
            error = 'Realtime could not interpret this command. Reopen Pilot to try again.';
            return [];
          }
        });
        if (active === session) channel.postMessage(error ? { error } : stop ? null : result);
        return;
      }
      if (typeof data !== 'string' || !data.trim() || data.length > 8000) return;
      const result = await session.run(data);
      if (active === session) channel.postMessage(result);
    };
    active ??= session;
    try {
      await api.pilotOpen(channel.name);
    } finally {
      if (active === session) active = undefined;
      session.cancel();
      channel.close();
    }
  };
}
