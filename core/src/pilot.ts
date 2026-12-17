// Spoken names in workspace palette order.
export const pilotColors = [
  'blue', 'purple', 'violet', 'lavender', 'pink', 'light pink', 'light blue', 'sky blue', 'cyan',
  'lime', 'green', 'teal', 'mauve', 'salmon', 'red', 'orange', 'yellow', 'tan',
] as const;

export const pilotTools = [
  'context', 'repositories', 'workspaces', 'createWorkspace', 'editWorkspace', 'deleteWorkspace', 'switchWorkspace', 'agents', 'openAgent', 'createAgent',
  'message', 'missions', 'openMission', 'startMission', 'activity', 'review', 'settings', 'ask',
] as const;

export type PilotCall = {
  tool: typeof pilotTools[number];
  workspace: string;
  color: string;
  agent: string;
  repository: string;
  mission: string;
  text: string;
  engine: string;
  model: string;
};

export type PilotRealtimeInput =
  | { type: 'start' | 'close' }
  | { type: 'audio'; audio: ArrayBuffer; sampleRate: number }
  | { type: 'truncate'; item: string; ms: number }
  | { type: 'result'; turn: number; text: string };

export type PilotRealtimeEvent =
  | { type: 'speech'; turn: number }
  | { type: 'processing' | 'done' | 'muted' | 'disconnected' }
  | { type: 'caption'; text: string }
  | { type: 'audio'; item: string; pcm: ArrayBuffer };
