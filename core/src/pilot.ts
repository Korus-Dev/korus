export const pilotTools = [
  'workspaces', 'createWorkspace', 'switchWorkspace', 'agents', 'openAgent', 'createAgent',
  'message', 'missions', 'openMission', 'startMission', 'activity', 'review', 'settings', 'ask',
] as const;

export type PilotCall = {
  tool: typeof pilotTools[number];
  workspace: string;
  agent: string;
  repository: string;
  mission: string;
  text: string;
  engine: string;
  model: string;
};
