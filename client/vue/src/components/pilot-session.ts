import { nextTick } from 'vue';
import { agentDisplayName } from '@workspace/core/agent-display';
import { missionAgentIds } from '@workspace/core/mission-attention';
import type { Agent, AppApi, AppSnapshot, CreateAgentInput, CreateTeamInput, Team } from '@workspace/core/contracts';
import type { CreateMissionInput, Mission } from '@workspace/core/missions';
import type { PilotCall } from '@workspace/core/pilot';
import { defaultTeamColor } from '@workspace/core/team-colors';
import { preferredProviderChoices } from './provider-selection';

type MissionTarget = Pick<Mission, 'id' | 'teamId' | 'outcome'>;
export type PilotHost = {
  snapshot(): AppSnapshot;
  selected(): string | null;
  repositories: AppApi['listSourceRepositories'];
  models: AppApi['listProviderModels'];
  interpret(id: string, request: string): Promise<PilotCall[]>;
  cancel(id: string): Promise<void>;
  createTeam(input: CreateTeamInput): Promise<Team | null | void>;
  createAgent(input: CreateAgentInput): Promise<Agent | null | void>;
  createMission(input: CreateMissionInput): Promise<MissionTarget>;
  lead(mission: MissionTarget): Promise<string>;
  update: (input: Parameters<AppApi['updateAgent']>[0]) => Promise<void>;
  openAgent(target: { teamId: string; agentId: string }): void;
  openMission(id: string): void;
  openTeam(id: string): void;
  settings(): void;
  send(id: string, prompt: string): Promise<unknown>;
  review: AppApi['startCodeReview'];
};

function same(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function unique<T>(items: T[], name: string, label: (item: T) => string, kind: string): T {
  const matches = items.filter(item => same(label(item), name));
  if (matches.length > 1) throw new Error(`Which ${kind} named “${name}”?`);
  if (!matches[0]) throw new Error(`Choose a ${kind}${name ? ' instead of “' + name + '”' : ''}.`);
  return matches[0];
}

function members(snapshot: AppSnapshot) {
  const owned = new Set(snapshot.missions?.flatMap(missionAgentIds));
  return snapshot.agents.filter(agent => !agent.sharedConversation && !owned.has(agent.id));
}

function required(value: string, field: string) {
  if (!value || value === '$last') throw new Error(`Please provide a ${field}.`);
  return value;
}

// Re-resolve remembered IDs against current membership before each action.
export class PilotSession {
  private recent: { workspace?: string; agent?: string; mission?: string } = {};
  private history: { request: string; result: string }[] = [];
  private pending?: AbortController;

  constructor(private host: PilotHost) {}

  cancel() { this.pending?.abort(); }

  private async selection(call: PilotCall, state: AppSnapshot, signal: AbortSignal) {
    if (!call.engine && !call.model) return undefined;
    const engines = preferredProviderChoices(state);
    const provider = call.engine ? unique(engines, call.engine, p => p, 'connected engine') : engines[0];
    if (!provider) throw new Error('Connect an engine in Settings.');
    if (!call.model) return { provider };
    const catalog = await this.host.models(null, provider);
    signal.throwIfAborted();
    const model = unique(catalog.filter(m => !m.hidden), call.model, m => m.model, 'model');
    return { provider, model: model.model };
  }

  async run(request: string) {
    if (this.pending) return 'Pilot is busy.';
    const controller = this.pending = new AbortController();
    const signal = controller.signal;
    const id = crypto.randomUUID();
    const cancel = () => { void this.host.cancel(id).catch(() => undefined); };
    const results: string[] = [];
    const snapshot = this.host.snapshot();
    const current = { workspace: snapshot.activeTeamId, agent: this.host.selected() };
    try {
      const repos = await this.host.repositories().catch(() => []);
      signal.throwIfAborted();
      const agents = members(snapshot);
      const inventory = snapshot.teams.map(team => ({
        workspace: team.name, id: team.id,
        agents: agents.filter(a => a.teamId === team.id).map(a => ({ name: agentDisplayName(a), id: a.id })),
        missions: snapshot.missions?.filter(m => m.teamId === team.id).map(m => ({ title: m.outcome, id: m.id })),
      }));
      signal.addEventListener('abort', cancel);
      const calls = await this.host.interpret(id, JSON.stringify({
        inventory, current, recent: this.recent, repositories: repos.map(r => r.name),
        engines: preferredProviderChoices(snapshot), history: this.history, request,
      }));
      signal.removeEventListener('abort', cancel);
      const question = calls.find(call => call.tool === 'ask');
      if (question) throw new Error(question.text || 'What would you like to do?');
      const sent = new Set<string>();
      const reviews = new Set<string>();
      const started = new Set<string>();
      for (const call of calls) {
        signal.throwIfAborted();
        const { tool, workspace, agent, repository, mission, text } = call;
        const state = this.host.snapshot();
        if ((call.engine || call.model) && !['createAgent', 'startMission', 'review'].includes(tool)) {
          throw new Error('Choose an engine or model when starting new work.');
        }
        if (tool === 'settings') {
          this.host.settings();
          results.push('Opened Settings.');
          continue;
        }
        if (tool === 'workspaces') {
          results.push(state.teams.map(t => t.name).join(', ') || 'No workspaces.');
          continue;
        }
        if (tool === 'createWorkspace') {
          required(workspace, 'workspace name');
          if (state.teams.some(t => same(t.name, workspace))) throw new Error(`${workspace} already exists.`);
          const created = await this.host.createTeam({ name: workspace, color: defaultTeamColor });
          if (!created || !same(created.name, workspace)) throw new Error('Could not confirm workspace creation.');
          this.recent = { workspace: created.id };
          current.workspace = created.id;
          current.agent = null;
          results.push(`Created ${workspace}.`);
          await nextTick();
          continue;
        }
        const useRecent = workspace === '$last' || (!workspace && (agent === '$last' || mission === '$last'));
        const team = workspace && !useRecent
          ? unique(state.teams, workspace, t => t.name, 'workspace')
          : state.teams.find(t => t.id === (useRecent ? this.recent.workspace : current.workspace));
        if (!team) throw new Error('Which workspace?');
        const group = members(state).filter(a => a.teamId === team.id);
        const missions = state.missions?.filter(m => m.teamId === team.id) ?? [];
        const findAgent = () => agent && agent !== '$last'
          ? unique(group, agent, agentDisplayName, 'agent')
          : group.find(a => a.id === (agent === '$last' ? this.recent.agent : current.agent));
        const report = (message: string) => results.push(`${team.name} · ${message}`);
        if (tool === 'switchWorkspace') {
          this.host.openTeam(team.id);
          current.workspace = team.id;
          current.agent = null;
          this.recent = { workspace: team.id };
          report('Opened workspace.');
        } else if (tool === 'agents' || tool === 'activity') {
          const rows = group.map(a => agentDisplayName(a) + (tool === 'activity' ? ' — ' + (a.statusText || a.status.type) : ''));
          if (tool === 'activity') rows.push(...missions.map(m => m.outcome + ' — ' + m.stage));
          report(rows.join(', ') || 'No agents.');
        } else if (tool === 'missions') {
          report(missions.map(m => m.outcome).join(', ') || 'No Missions.');
        } else if (tool === 'openMission') {
          const target = mission === '$last' ? missions.find(m => m.id === this.recent.mission)
            : unique(missions, mission, m => m.outcome, 'Mission');
          if (!target) throw new Error('Which Mission?');
          this.host.openMission(target.id);
          this.recent = { workspace: team.id, mission: target.id };
          report('Opened ' + target.outcome);
        } else if (tool === 'startMission') {
          required(text, 'Mission brief');
          const member = findAgent() ?? (!agent && group.find(a => !a.remoteConnectionId));
          if (!member || member.remoteConnectionId) throw new Error('Choose a local agent for this Mission.');
          const outcome = (mission || text).slice(0, 200);
          const key = JSON.stringify([team.id, text]);
          if (started.has(key)) continue;
          started.add(key);
          if (missions.some(m => same(m.outcome, outcome))) throw new Error('That Mission already exists.');
          const choice = await this.selection(call, state, signal);
          signal.throwIfAborted();
          const created = await this.host.createMission({ teamId: team.id, orchestratorMemberId: member.id, outcome, workflowType: 'shapeAndShipFeature' });
          if (created?.teamId !== team.id || !same(created.outcome, outcome)) throw new Error('Could not confirm Mission creation.');
          this.recent = { workspace: team.id, mission: created.id };
          report('Created Mission ' + created.outcome);
          signal.throwIfAborted();
          this.host.openMission(created.id);
          const lead = await this.host.lead(created);
          signal.throwIfAborted();
          if (choice) await this.host.update({ id: lead, selection: choice });
          signal.throwIfAborted();
          await this.host.send(lead, text);
          report('Submitted brief to Mission lead.');
        } else if (tool === 'createAgent') {
          required(agent, 'new agent name');
          if (group.some(a => same(agentDisplayName(a), agent))) throw new Error(`${agent} already exists in ${team.name}.`);
          const repo = unique(repos, repository, r => r.name, 'repository');
          const choice = await this.selection(call, state, signal);
          signal.throwIfAborted();
          const created = await this.host.createAgent({ name: agent, teamId: team.id, folder: repo.path, sourceRepositoryName: repo.name, selection: choice });
          if (!created || created.teamId !== team.id || created.name !== agent || group.some(a => a.id === created.id)) throw new Error('Could not confirm agent creation.');
          this.recent = { workspace: team.id, agent: created.id };
          current.workspace = team.id;
          current.agent = created.id;
          report(`Created ${agent} on ${repo.name}.`);
          await nextTick();
        } else {
          const target = findAgent();
          if (!target) throw new Error(`Which agent in ${team.name}?`);
          const name = agentDisplayName(target);
          if (tool === 'message') {
            required(text, 'message');
            const key = JSON.stringify([target.id, text]);
            if (sent.has(key)) continue;
            sent.add(key);
            await this.host.send(target.id, text);
            report(`Submitted to ${name}.`);
          } else if (tool === 'openAgent') {
            current.workspace = team.id;
            current.agent = target.id;
            this.host.openAgent({ teamId: team.id, agentId: target.id });
            report('Opened ' + name);
          } else if (tool === 'review') {
            if (reviews.has(target.id)) continue;
            reviews.add(target.id);
            if (target.codeReview || target.status.type !== 'idle' || target.pendingPrompts?.length) throw new Error(`${name} is busy or already in review.`);
            const choice = await this.selection(call, state, signal);
            signal.throwIfAborted();
            await this.host.review(target.id, { scope: { type: 'uncommitted' }, threadMode: 'independent', instructions: text || undefined, selection: choice });
            report('Started review for ' + name);
          } else throw new Error('Unknown action.');
          this.recent = { workspace: team.id, agent: target.id };
        }
      }
    } catch (error) {
      if (!signal.aborted) results.push(error instanceof Error ? error.message : String(error));
    } finally {
      signal.removeEventListener('abort', cancel);
      this.pending = undefined;
    }
    if (signal.aborted) results.push('Cancelled.');
    const result = results.join('\n');
    this.history = [...this.history.slice(-3), { request, result: result.slice(0, 1200) }];
    return result;
  }
}
