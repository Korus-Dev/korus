import { nextTick } from 'vue';
import { agentDisplayName } from '@workspace/core/agent-display';
import { missionAgentIds } from '@workspace/core/mission-attention';
import type { Agent, AppApi, AppSnapshot, CreateAgentInput, CreateTeamInput, Team, UpdateTeamInput } from '@workspace/core/contracts';
import type { CreateMissionInput, Mission } from '@workspace/core/missions';
import { pilotColors, type PilotCall } from '@workspace/core/pilot';
import { defaultTeamColor, teamColors } from '@workspace/core/team-colors';
import { PilotFeedback, pilotAgent, pilotContext, repositoryContext, resolveRepository, type PilotView } from './pilot-context';
import { preferredProviderChoices } from './provider-selection';

type MissionTarget = Pick<Mission, 'id' | 'teamId' | 'outcome'>;
export type PilotHost = {
  snapshot(): AppSnapshot;
  view(): PilotView;
  updateTeam(input: UpdateTeamInput): Promise<void>;
  confirmClose(team: Team, signal: AbortSignal): Promise<'close' | null>;
  closeTeam(id: string): Promise<void>;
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
  if (matches.length > 1) throw new PilotFeedback(`Which ${kind} named “${name}”?`);
  if (!matches[0]) throw new PilotFeedback(`Choose a ${kind}${name ? ' instead of “' + name + '”' : ''}.`);
  return matches[0];
}

function members(snapshot: AppSnapshot) {
  const owned = new Set(snapshot.missions?.flatMap(missionAgentIds));
  return snapshot.agents.filter(agent => !agent.sharedConversation && !owned.has(agent.id));
}

function required(value: string, field: string) {
  if (!value || value === '$last') throw new PilotFeedback(`Please provide a ${field}.`);
  return value;
}

// Re-resolve remembered IDs against current membership before each action.
export class PilotSession {
  private recent: { workspace?: string; agent?: string; mission?: string } = {};
  private history: { request: string; result: string }[] = [];
  private readonly pending = new Set<AbortController>();
  private actions = Promise.resolve();
  private previousIds = new Set<string>();

  constructor(private host: PilotHost) {}

  cancel() {
    for (const controller of this.pending) controller.abort();
  }

  private async selection(call: PilotCall, state: AppSnapshot, signal: AbortSignal, hostId?: string) {
    if (call.tool !== 'createAgent' && !call.engine && !call.model) return undefined;
    const engines = preferredProviderChoices(state, hostId);
    const provider = call.engine ? unique(engines, call.engine, p => p, 'connected engine') : engines[0];
    if (!provider) throw new PilotFeedback('Connect an engine in Settings.');
    if (!call.model) return { provider };
    const catalog = await this.host.models(null, provider, hostId);
    signal.throwIfAborted();
    const model = unique(catalog.filter(m => !m.hidden), call.model, m => m.model, 'model');
    return { provider, model: model.model };
  }

  async run(request: string, interpret = this.host.interpret) {
    if (request && this.pending.size) return 'Pilot is busy.';
    const controller = new AbortController();
    this.pending.add(controller);
    let release: (() => void) | undefined;
    const signal = controller.signal;
    const id = crypto.randomUUID();
    const cancel = () => { void this.host.cancel(id).catch(() => undefined); };
    const results: string[] = [];
    try {
      let current = { ...this.host.view() };
      const repos = await this.host.repositories().catch(() => null);
      signal.throwIfAborted();
      const snapshot = this.host.snapshot();
      const agents = members(snapshot);
      // Old free-text results can name agents and Missions that have disappeared.
      const ids = new Set([...agents, ...snapshot.teams, ...(snapshot.missions ?? [])].map(item => item.id));
      if ([...this.previousIds, ...Object.values(this.recent)].some(id => !ids.has(id))) this.history = [];
      this.previousIds = ids;
      if (this.recent.workspace && !ids.has(this.recent.workspace)) this.recent = {};
      if (this.recent.agent && !ids.has(this.recent.agent)) delete this.recent.agent;
      if (this.recent.mission && !ids.has(this.recent.mission)) delete this.recent.mission;
      const initial = pilotContext(snapshot, current, agents, repos ?? []);
      const inventory = snapshot.teams.map(team => ({
        workspace: team.name, id: team.id, color: pilotColors[teamColors.findIndex(color => color === team.color)],
        agents: team.id === current.workspaceId ? undefined : agents.filter(a => a.teamId === team.id).map(a => pilotAgent(snapshot, a, repos ?? [])),
        missions: (snapshot.missions ?? []).filter(m => m.teamId === team.id).map(m => ({ title: m.outcome, id: m.id, status: m.status })),
      }));
      if (request) signal.addEventListener('abort', cancel);
      const calls = await interpret(id, JSON.stringify({
        current: initial, inventory, recent: this.recent,
        repositoryScan: repos ? 'local' : 'failed', repositories: repos?.map(repositoryContext) ?? [],
        engines: preferredProviderChoices(snapshot), history: this.history, request: request || undefined,
      }));
      signal.removeEventListener('abort', cancel);
      // Realtime must hear stop while a confirmation is open. Only action batches wait.
      if (calls.length) {
        const previous = this.actions;
        this.actions = new Promise<void>(resolve => { release = resolve; });
        await previous;
        signal.throwIfAborted();
      }
      const question = calls.find(call => call.tool === 'ask');
      if (question) throw new PilotFeedback(question.text || 'What would you like to do?');
      if (calls.length > 1 && calls.some(call => call.tool === 'deleteWorkspace')) {
        throw new PilotFeedback('Please ask to close one workspace separately.');
      }
      const sent = new Set<string>();
      const reviews = new Set<string>();
      const started = new Set<string>();
      for (const call of calls) {
        signal.throwIfAborted();
        const { tool, workspace, agent, repository, mission, text } = call;
        const state = this.host.snapshot();
        if ((call.engine || call.model) && !['createAgent', 'startMission', 'review'].includes(tool)) {
          throw new PilotFeedback('Choose an engine or model when starting new work.');
        }
        if (tool === 'context') {
          const visible = pilotContext(state, current, members(state), repos ?? []);
          results.push([visible.workspace && 'Workspace ' + visible.workspace, visible.agent ?? (visible.workspace && 'No agent selected'),
            visible.repository, visible.branch, visible.mission,
            visible.surface !== 'agent' && visible.surface, visible.panel].filter(Boolean).join(' · ') || 'No workspace selected.');
          continue;
        }
        if (tool === 'repositories') {
          if (!repos) throw new PilotFeedback('Could not load repositories. Check your source folder in Settings.');
          results.push(repos.map(repo => repo.name).join(', ') || 'No Git repositories found in your source folder.');
          continue;
        }
        if (tool === 'settings') {
          this.host.settings();
          current = { surface: 'settings', workspaceId: current.workspaceId, agentId: null };
          results.push('Opened Settings.');
          continue;
        }
        if (tool === 'workspaces') {
          results.push(state.teams.map(t => t.name).join(', ') || 'No workspaces.');
          continue;
        }
        const color = teamColors[pilotColors.findIndex(name => name === call.color)];
        if (call.color && !color) throw new PilotFeedback('Choose a workspace palette color.');
        if (tool === 'createWorkspace') {
          required(workspace, 'workspace name');
          if (state.teams.some(t => same(t.name, workspace))) throw new PilotFeedback(`${workspace} already exists.`);
          const created = await this.host.createTeam({ name: workspace, color: color ?? defaultTeamColor });
          if (!created || !same(created.name, workspace)) throw new PilotFeedback('Could not confirm workspace creation.');
          this.recent = { workspace: created.id };
          current = { surface: 'agent', workspaceId: created.id, agentId: null };
          results.push(`Created ${workspace}.`);
          await nextTick();
          continue;
        }
        const useRecent = workspace === '$last' || (!workspace && (agent === '$last' || mission === '$last'));
        const team = workspace && !useRecent
          ? unique(state.teams, workspace, t => t.name, 'workspace')
          : state.teams.find(t => t.id === (useRecent ? this.recent.workspace : current.workspaceId));
        if (!team) throw new PilotFeedback('Which workspace?');
        const group = members(state).filter(a => a.teamId === team.id);
        const missions = state.missions?.filter(m => m.teamId === team.id) ?? [];
        const describe = (candidate: Agent) => pilotAgent(state, candidate, repos ?? []);
        const label = (candidate: Agent) => {
          const entry = describe(candidate);
          const name = entry.branch && entry.branch !== entry.name ? entry.name + ' (' + entry.branch + ')' : entry.name;
          return entry.repository && entry.repository !== entry.name ? entry.repository + ' ' + name : name;
        };
        const findAgent = () => {
          if (!agent && !repository) return group.find(a => a.id === current.agentId);
          const byId = agents.some(candidate => candidate.id === agent);
          const targetId = agent === '$last' ? this.recent.agent : byId ? agent : undefined;
          const matches = group.filter(candidate => {
            const entry = describe(candidate);
            if (repository && (!entry.repository || !same(entry.repository, repository))) return false;
            if (targetId || agent === '$last') return candidate.id === targetId;
            if (!agent) return true;
            return [entry.name, entry.branch].some(label => label && (same(label, agent)
              || (entry.repository && same(entry.repository + ' ' + label, agent))));
          });
          if (matches.length !== 1) throw new PilotFeedback(agent && !targetId && agent !== '$last'
            ? 'Which agent named “' + agent + '” in ' + team.name + '?' : 'Which agent in ' + team.name + '?');
          return matches[0];
        };
        const report = (message: string) => results.push(`${team.name} · ${message}`);
        if (tool === 'editWorkspace') {
          if (!text && !color) throw new PilotFeedback('What name or color would you like?');
          const name = text || team.name;
          if (state.teams.some(item => item.id !== team.id && same(item.name, name))) throw new PilotFeedback(name + ' already exists.');
          const input = { id: team.id, name, color: color ?? team.color ?? defaultTeamColor };
          await this.host.updateTeam(input);
          await nextTick();
          const updated = this.host.snapshot().teams.find(item => item.id === team.id);
          if (updated?.name !== name || updated.color !== input.color) throw new PilotFeedback('Could not confirm workspace update.');
          this.recent = { workspace: team.id };
          results.push('Updated ' + name + (color ? ' · ' + call.color : ''));
        } else if (tool === 'deleteWorkspace') {
          if (state.teams.length <= 1) throw new PilotFeedback('At least one workspace must remain open.');
          const name = team.name;
          if (await this.host.confirmClose(team, signal) !== 'close') throw new PilotFeedback('Kept ' + name + '.');
          signal.throwIfAborted();
          const latest = this.host.snapshot().teams;
          if (latest.length <= 1 || !latest.some(item => item.id === team.id && item.name === name)) {
            throw new PilotFeedback('The workspace changed. Please try again.');
          }
          await this.host.closeTeam(team.id);
          await nextTick();
          if (this.host.snapshot().teams.some(item => item.id === team.id)) throw new PilotFeedback('Could not confirm workspace closure.');
          if (this.recent.workspace === team.id) this.recent = {};
          results.push('Closed ' + name + '.');
        } else if (tool === 'switchWorkspace') {
          this.host.openTeam(team.id);
          await nextTick();
          signal.throwIfAborted();
          current = { ...this.host.view() };
          if (current.workspaceId !== team.id) throw new PilotFeedback('Could not confirm workspace selection.');
          this.recent = { workspace: team.id };
          report('Opened workspace.');
        } else if (tool === 'agents' || tool === 'activity') {
          const rows = group.map(a => label(a) + (tool === 'activity' ? ' — ' + (a.statusText || a.status.type) : ''));
          if (tool === 'activity') rows.push(...missions.map(m => m.outcome + ' — ' + m.stage));
          const heading = tool === 'agents' ? 'Agents' : 'Activity';
          results.push(rows.length ? heading + ' in ' + team.name + ' — ' + rows.join(', ') : 'No agents in ' + team.name + '.');
        } else if (tool === 'missions') {
          const titles = missions.map(m => 'Mission “' + m.outcome + '”');
          results.push(titles.length ? 'Workspace ' + team.name + ' — ' + titles.join(', ') : 'No Missions in ' + team.name + '.');
        } else if (tool === 'openMission') {
          const target = mission === '$last' ? missions.find(m => m.id === this.recent.mission)
            : unique(missions, mission, m => m.outcome, 'Mission');
          if (!target) throw new PilotFeedback('Which Mission?');
          this.host.openMission(target.id);
          current = { surface: 'mission', workspaceId: team.id, missionId: target.id, agentId: null };
          this.recent = { workspace: team.id, mission: target.id };
          report('Opened ' + target.outcome);
        } else if (tool === 'startMission') {
          required(text, 'Mission brief');
          const hasSelection = current.workspaceId === team.id && current.agentId;
          const member = findAgent() ?? (!hasSelection && !agent && group.find(a => !a.remoteConnectionId));
          if (!member || member.remoteConnectionId) throw new PilotFeedback('Choose a local agent for this Mission.');
          const outcome = (mission || text).slice(0, 200);
          const key = JSON.stringify([team.id, text]);
          if (started.has(key)) continue;
          started.add(key);
          if (missions.some(m => same(m.outcome, outcome))) throw new PilotFeedback('That Mission already exists.');
          const choice = await this.selection(call, state, signal);
          signal.throwIfAborted();
          const created = await this.host.createMission({ teamId: team.id, orchestratorMemberId: member.id, outcome, workflowType: 'shapeAndShipFeature' });
          if (created?.teamId !== team.id || !same(created.outcome, outcome)) throw new PilotFeedback('Could not confirm Mission creation.');
          this.recent = { workspace: team.id, mission: created.id };
          report('Created Mission ' + created.outcome);
          signal.throwIfAborted();
          this.host.openMission(created.id);
          current = { surface: 'mission', workspaceId: team.id, missionId: created.id, agentId: null };
          const lead = await this.host.lead(created);
          signal.throwIfAborted();
          if (choice) await this.host.update({ id: lead, selection: choice });
          signal.throwIfAborted();
          await this.host.send(lead, text);
          report('Submitted brief to Mission lead.');
        } else if (tool === 'createAgent') {
          required(agent, 'new agent name');
          if (group.some(a => same(agentDisplayName(a), agent))) throw new PilotFeedback(`${agent} already exists in ${team.name}.`);
          const repo = resolveRepository(repos, repository);
          const choice = await this.selection(call, state, signal);
          signal.throwIfAborted();
          const created = await this.host.createAgent({ name: agent, teamId: team.id, folder: repo.path, sourceRepositoryName: repo.name, selection: choice });
          if (!created || created.teamId !== team.id || created.name !== agent || group.some(a => a.id === created.id)) throw new PilotFeedback('Could not confirm agent creation.');
          this.recent = { workspace: team.id, agent: created.id };
          current = { surface: 'agent', workspaceId: team.id, agentId: created.id };
          report(`Created ${agent} on ${repo.name}.`);
          await nextTick();
        } else {
          const target = findAgent();
          if (!target) throw new PilotFeedback(`Which agent in ${team.name}?`);
          const name = label(target);
          if (tool === 'message') {
            required(text, 'message');
            const key = JSON.stringify([target.id, text]);
            if (sent.has(key)) continue;
            sent.add(key);
            await this.host.send(target.id, text);
            report(`Submitted to ${name}.`);
          } else if (tool === 'openAgent') {
            current = { surface: 'agent', workspaceId: team.id, agentId: target.id };
            this.host.openAgent({ teamId: team.id, agentId: target.id });
            report('Opened ' + name);
          } else if (tool === 'review') {
            if (reviews.has(target.id)) continue;
            reviews.add(target.id);
            const ensureIdle = (agent: Agent) => {
              if (agent.codeReview || agent.status.type !== 'idle' || agent.pendingPrompts?.length) {
                throw new PilotFeedback(name + ' is busy or already in review.');
              }
            };
            ensureIdle(target);
            const hostId = target.remoteConnectionId;
            const teamId = team.id;
            const folder = target.folder;
            const repo = describe(target).repository;
            const choice = await this.selection(call, state, signal, hostId);
            signal.throwIfAborted();
            const latest = this.host.snapshot();
            const live = members(latest).find(item => item.id === target.id);
            if (!live || live.teamId !== teamId || live.remoteConnectionId !== hostId || live.folder !== folder
              || pilotAgent(latest, live, repos ?? []).repository !== repo) {
              throw new PilotFeedback('The review target changed. Please try again.');
            }
            ensureIdle(live);
            await this.host.review(target.id, { scope: { type: 'uncommitted' }, threadMode: 'independent', instructions: text || undefined, selection: choice });
            report('Started review for ' + name);
          } else throw new PilotFeedback('Unknown action.');
          this.recent = { workspace: team.id, agent: target.id };
        }
      }
    } catch (error) {
      if (!signal.aborted) results.push(error instanceof PilotFeedback ? error.message : 'Pilot could not complete the request. Please try again.');
    } finally {
      signal.removeEventListener('abort', cancel);
      this.pending.delete(controller);
      release?.();
    }
    if (signal.aborted) results.push('Cancelled.');
    const result = results.join('\n');
    if (request) this.history = [...this.history.slice(-3), { request, result: result.slice(0, 1200) }];
    return result;
  }
}
