import { expect, it, vi } from 'vitest';
import { closeAgentInSnapshot } from '@workspace/core/agent-manager';
import { createMission, deleteMission } from '@workspace/core/missions';
import { createInitialSnapshot } from '@workspace/core/snapshot';
import { harnessProviders } from '@workspace/core/contracts/shared';
import type { PilotCall } from '@workspace/core/pilot';
import { PilotSession, type PilotHost } from '../pilot-session';

function call(tool: PilotCall['tool'], fields: Partial<PilotCall> = {}): PilotCall {
  return { tool, color: '', workspace: '', agent: '', repository: '', mission: '', engine: '', model: '', text: '', ...fields };
}

function setup() {
  const snapshot = createInitialSnapshot();
  snapshot.providerConnections = harnessProviders.slice(0, 2).map(provider => ({ provider, connected: true, installed: true, checking: false }));
  const member = snapshot.agents[0]!;
  snapshot.teams[0]!.name = 'Mobile';
  member.name = 'Sam';
  member.status = { type: 'working' };
  const interpret = vi.fn<PilotHost['interpret']>();
  const send = vi.fn(async () => {});
  const cancel = vi.fn(async () => {});
  const open = vi.fn();
  const mission = vi.fn(async ({ outcome }: { outcome: string }) => ({ id: 'mission', outcome, teamId: member.teamId! }));
  const review = vi.fn<PilotHost['review']>();
  const models = vi.fn<PilotHost['models']>();
  const view = vi.fn<PilotHost['view']>(() => ({ surface: 'agent', workspaceId: snapshot.activeTeamId, agentId: null }));
  const repositories = vi.fn<PilotHost['repositories']>(async () => [{ name: 'website', path: '/website', worktrees: [] }]);
  const updateTeam = vi.fn<PilotHost['updateTeam']>(async input => {
    Object.assign(snapshot.teams.find(team => team.id === input.id)!, input);
  });
  const confirmClose = vi.fn<PilotHost['confirmClose']>(async () => null);
  const closeTeam = vi.fn<PilotHost['closeTeam']>(async id => {
    snapshot.teams = snapshot.teams.filter(t => t.id !== id);
  });
  const session = new PilotSession({
    snapshot: () => snapshot, view, interpret, cancel, send, updateTeam, confirmClose, closeTeam,
    repositories,
    createTeam: async input => {
      const team = { ...input, agentIds: [], id: 'new' };
      snapshot.teams.push(team);
      return team;
    },
    createAgent: async input => {
      const agent = { ...member, ...input, id: 'newAgent' };
      snapshot.agents.push(agent);
      return agent;
    },
    openAgent: open, openTeam: workspaceId => {
      const team = snapshot.teams.find(t => t.id === workspaceId)!;
      view.mockReturnValue({ surface: 'agent', workspaceId, agentId: team.activeAgentId ?? null });
    }, settings: vi.fn(), review, models,
    createMission: mission, openMission: vi.fn(), lead: async () => 'lead', update: vi.fn(),
  });
  return { member, snapshot, session, interpret, send, open, cancel, mission, review, models, view, repositories, updateTeam, confirmClose, closeTeam };
}

it('targets the new agent across turns even with no selection and sends each message once', async () => {
  const { session, interpret, send, snapshot } = setup();
  const first = call('message', { workspace: '$last', agent: '$last', text: 'Review the landing page' });
  interpret.mockResolvedValueOnce([
    call('createWorkspace', { workspace: 'Marketing' }),
    call('createAgent', { workspace: '$last', agent: 'Web', repository: 'website' }), first, first,
  ]).mockResolvedValueOnce([{ ...first, text: 'Check tests too' }]);
  expect(await session.run('Create Marketing and ask a website agent to review the landing page')).toContain('Marketing');
  expect(snapshot.agents.at(-1)).toMatchObject({ teamId: 'new', folder: '/website' });
  expect(await session.run('Ask it to check tests too')).toContain('Web');
  expect(send.mock.calls).toEqual([['newAgent', first.text], ['newAgent', 'Check tests too']]);
});

it.each(['preferred', 'explicit'])('creates agents with the %s local engine', async choice => {
  const { snapshot, session, interpret } = setup();
  const [first, preferred] = harnessProviders;
  snapshot.general.preferredProviders = { local: preferred };
  const engine = choice === 'explicit' ? first : '';
  interpret.mockResolvedValueOnce([call('createAgent', { agent: 'Web', repository: 'website', engine })]);
  await session.run('Create Web' + (engine && ' with ' + engine));
  expect(snapshot.agents.at(-1)).toMatchObject({ name: 'Web', selection: { provider: engine || preferred } });
});

it('scopes activity and delivers the brief to the new Mission lead', async () => {
  const { member, session, interpret, mission, send } = setup();
  interpret.mockResolvedValueOnce([call('activity', { workspace: 'mobile' })])
    .mockResolvedValueOnce([call('startMission', { workspace: 'Mobile', agent: 'Sam', text: 'Ship offline mode' })]);
  expect(await session.run('What’s happening with the mobile team?')).toMatch(/Sam.*working/);
  await session.run('Start a mission to ship offline mode');
  expect(mission).toHaveBeenCalledWith(expect.objectContaining({ orchestratorMemberId: member.id }));
  expect(send).toHaveBeenCalledWith('lead', 'Ship offline mode');
});

it('stops after ambiguous targets, preserves completed results and ignores late calls on cancellation', async () => {
  const { member, session, snapshot, interpret, send, cancel } = setup();
  snapshot.agents.push({ ...member, id: 'another' });
  const message = call('message', { agent: 'Sam', workspace: 'Mobile', text: 'Go' });
  interpret.mockResolvedValueOnce([call('createWorkspace', { workspace: 'Design' }), message]);
  expect(await session.run('Create Design then message Sam')).toMatch(/Design[\s\S]*Sam/);
  let resolve!: (value: PilotCall[]) => void;
  interpret.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const pending = session.run('Try again');
  await vi.waitFor(() => expect(resolve).toBeDefined());
  session.cancel();
  resolve([call('message', { ...message, agent: '$last' })]);
  expect(await pending).toMatch(/cancel/i);
  expect(cancel).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});

it('refuses to replace active work, then starts one independent review using a validated model', async () => {
  const { member, snapshot, interpret, models, review, session } = setup();
  snapshot.providerConnections = [{ provider: member.provider, connected: true, installed: true, checking: false }];
  const request = call('review', { agent: 'Sam', engine: member.provider, model: 'small' });
  interpret.mockResolvedValue([request, request]);
  await session.run('Review Sam’s work');
  expect(review).not.toHaveBeenCalled();
  member.status = { type: 'idle' };
  models.mockResolvedValueOnce([]).mockResolvedValue([{ id: 'm1', model: 'small', displayName: 'Small' }]);
  await session.run('Review with small');
  expect(review).not.toHaveBeenCalled();
  await session.run('Retry');
  expect(review).toHaveBeenCalledOnce();
  expect(review).toHaveBeenCalledWith(member.id, expect.objectContaining({
    threadMode: 'independent', selection: { provider: member.provider, model: 'small' },
  }));
});

it('keeps the opened agent for the next step and stops on a rejected send', async () => {
  const { member, session, interpret, open, send } = setup();
  interpret.mockResolvedValueOnce([call('openAgent', { agent: 'Sam' }), call('message', { text: 'First' }), call('message', { text: 'Next' })]);
  send.mockRejectedValueOnce(new Error('Offline /private/checkout'));
  const result = await session.run('Open Sam and ask for an update');
  expect(result).toMatch(/Opened.*Sam[\s\S]*could not/i);
  expect(result).not.toContain('/private/checkout');
  interpret.mockResolvedValueOnce([call('context')]);
  await session.run('What happened?');
  expect(interpret.mock.calls[1]![1]).not.toContain('/private/checkout');
  expect(open).toHaveBeenCalledWith({ teamId: member.teamId, agentId: member.id });
  expect(send).toHaveBeenCalledOnce();
});

it('sends workspace context without an empty request when speech carries the command', async () => {
  const { session, snapshot, view } = setup();
  snapshot.teams.push({ id: 'other', name: 'golf', agentIds: [] });
  const live = vi.fn<PilotHost['interpret']>().mockResolvedValue([call('switchWorkspace', { workspace: 'Golf' })]);
  await session.run('', live);
  const context = JSON.parse(live.mock.calls[0]![1]);
  expect(context.inventory).toContainEqual(expect.objectContaining({ workspace: 'golf' }));
  expect(context).not.toHaveProperty('request');
  expect(view().workspaceId).toBe('other');
});

it('grounds each request in the visible workspace, focused conversation and local checkouts', async () => {
  const { session, interpret, view, member, repositories, snapshot } = setup();
  const workspaceId = member.teamId!;
  view.mockReturnValue({ surface: 'agent', workspaceId, agentId: member.id, panel: 'files' });
  member.folder = '/private/user/src/app-feature';
  snapshot.sourceFolder.path = '/private/user/src';
  member.workspace = { kind: 'git', branch: 'feature', repositoryName: 'desktop', folder: member.folder,
    repositoryRoot: member.folder, primaryWorktreeRoot: '/private/user/src/desktop', isLinkedWorktree: true, updatedAt: '' };
  repositories.mockResolvedValue([{ name: 'desktop', path: '/private/user/src/desktop',
    remoteIdentity: 'github.com/korus-dev/korus', worktrees: [{ name: 'feature', path: member.folder }] }]);
  interpret.mockResolvedValue([call('context')]);
  expect(await session.run('Where am I?')).toMatch(/Mobile.*Sam.*desktop/);
  const prompt = interpret.mock.calls[0]![1];
  expect(JSON.parse(prompt)).toMatchObject({
    current: { surface: 'agent', panel: 'files', workspace: 'Mobile', agent: 'Sam', repository: 'desktop', branch: 'feature' },
    repositories: [{ name: 'desktop', remote: 'github.com/korus-dev/korus' }],
    request: 'Where am I?',
  });
  expect(prompt).not.toContain('/private/user');
  view.mockReturnValue({ surface: 'settings', panel: 'general', workspaceId, agentId: null });
  expect(await session.run('And now?')).toContain('Workspace Mobile · No agent selected');
  expect(JSON.parse(interpret.mock.calls[1]![1])).toMatchObject({
    current: { surface: 'settings', panel: 'general', workspace: 'Mobile', agent: null },
    history: [{ request: 'Where am I?' }],
  });
});

it.each(['Chorus', 'K-O-R-U-S', 'korus-dev/korus'])('matches spoken %s to one known checkout by Git identity', async repository => {
  const { session, interpret, repositories, snapshot } = setup();
  repositories.mockResolvedValue([{ name: 'desktop', path: '/src/desktop', worktrees: [], remoteIdentity: 'github.com/korus-dev/korus' }]);
  interpret.mockResolvedValue([call('createAgent', { agent: 'Web', repository })]);
  await session.run('Create an agent for ' + repository);
  expect(snapshot.agents.at(-1)).toMatchObject({ name: 'Web', folder: '/src/desktop' });
});

it('asks about ambiguous checkouts and never creates on a guessed path or failed scan', async () => {
  const { session, interpret, repositories, snapshot } = setup();
  const before = snapshot.agents.length;
  repositories.mockResolvedValue(['first', 'second'].map(name => ({
    name, path: '/src/' + name, worktrees: [], remoteIdentity: 'github.com/' + name + '/korus',
  })));
  interpret.mockResolvedValue([call('createAgent', { agent: 'Dev', repository: 'Chorus' })]);
  expect(await session.run('Create an agent for Chorus')).toMatch(/first.*second/);
  expect(snapshot.agents).toHaveLength(before);
  repositories.mockRejectedValue(new Error('private scan detail'));
  expect(await session.run('Try again')).toMatch(/could not load/i);
  expect(snapshot.agents).toHaveLength(before);
  expect(interpret.mock.calls[1]![1]).not.toContain('private scan detail');
});

it('renames and recolors the visible workspace, and requires confirmation before closing it', async () => {
  const { session, snapshot, interpret, view, confirmClose, closeTeam, updateTeam } = setup();
  const team = { ...snapshot.teams[0]!, id: 'other', name: 'Other', agentIds: [] };
  snapshot.teams.push(team);
  view.mockReturnValue({ surface: 'agent', workspaceId: team.id, agentId: null });
  interpret.mockResolvedValueOnce([call('editWorkspace', { text: 'Design', color: 'green' })])
    .mockResolvedValue([call('deleteWorkspace')]);
  expect(await session.run('Rename this workspace Design and make it green')).toContain('Design');
  expect(updateTeam).toHaveBeenCalledWith({ id: 'other', name: 'Design', color: '#46A857' });
  await session.run('Close it');
  expect(confirmClose).toHaveBeenCalledWith(team, expect.any(AbortSignal));
  expect(closeTeam).not.toHaveBeenCalled();
  confirmClose.mockResolvedValueOnce('close');
  expect(await session.run('Close it')).toContain('Closed Design');
  expect(closeTeam).toHaveBeenCalledWith('other');
  view.mockReturnValue({ surface: 'agent', workspaceId: snapshot.activeTeamId, agentId: null });
  await session.run('Close the last one');
  expect(closeTeam).toHaveBeenCalledOnce();
  expect(confirmClose).toHaveBeenCalledTimes(2);
});

it('stops a pending workspace closure when Pilot is dismissed during confirmation', async () => {
  const { session, snapshot, interpret, confirmClose, closeTeam } = setup();
  snapshot.teams.push({ id: 'other', name: 'Other', agentIds: [] });
  interpret.mockResolvedValue([call('deleteWorkspace', { workspace: 'Other' })]);
  confirmClose.mockImplementationOnce(async () => { session.cancel(); return 'close' as const; });
  await session.run('Close Other');
  expect(confirmClose).toHaveBeenCalledOnce();
  expect(closeTeam).not.toHaveBeenCalled();
});

it('refreshes workspace agents on each prompt and resolves a repository and branch even with duplicate main agents', async () => {
  const { session, interpret, member, snapshot, open, send, view } = setup();
  closeAgentInSnapshot(snapshot, snapshot.agents[1]!.id);
  const git = (repositoryName: string, branch: string) => ({
    kind: 'git' as const, repositoryName, branch, folder: '/private/' + repositoryName,
    repositoryRoot: '/private/repo', primaryWorktreeRoot: '/private/repo', updatedAt: '', isLinkedWorktree: false,
  });
  member.name = null;
  member.workspace = git('other-sdk', 'main');
  const target: typeof member = { ...member, name: 'Driver', id: 'driver-id', workspace: git('codex-sdk', 'main'), status: { type: 'idle' } };
  const other = { ...member, id: 'outside', teamId: 'design' };
  snapshot.teams.push({ id: 'design', name: 'Design', agentIds: [other.id] });
  snapshot.teams[0]!.agentIds.push(target.id);
  snapshot.agents.push(target, other, { ...target, id: 'shared', sharedConversation: { joinId: 'joined' } });
  interpret.mockResolvedValueOnce([call('openAgent', { agent: target.id })])
    .mockResolvedValueOnce([call('message', { agent: 'main', repository: 'codex-sdk', text: 'Check tests' })])
    .mockResolvedValueOnce([call('openAgent', { agent: 'codex-sdk main' })])
    .mockResolvedValueOnce([call('message', { agent: target.id, text: 'Wrong workspace' })]);
  await session.run('Open codex-sdk main');
  const prompt = interpret.mock.calls[0]![1];
  expect(JSON.parse(prompt).current.agents).toEqual([
    expect.objectContaining({ id: member.id, name: 'main', repository: 'other-sdk', branch: 'main' }),
    expect.objectContaining({ id: target.id, name: 'Driver', repository: 'codex-sdk', branch: 'main' }),
  ]);
  expect(prompt).not.toContain('/private/');
  expect(open).toHaveBeenCalledWith({ teamId: member.teamId, agentId: target.id });
  await session.run('Ask codex-sdk main to check tests');
  expect(send).toHaveBeenCalledWith(target.id, 'Check tests');
  target.name = null;
  expect(await session.run('Open codex-sdk main again')).toContain('codex-sdk main');
  expect(open).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenLastCalledWith({ teamId: member.teamId, agentId: target.id });
  view.mockReturnValue({ surface: 'agent', workspaceId: 'design', agentId: null });
  await session.run('Ask it again');
  expect(JSON.parse(interpret.mock.calls[3]![1]).current.agents).toEqual([expect.objectContaining({ id: other.id })]);
  expect(send).toHaveBeenCalledOnce();
});

it('never substitutes another repository’s main agent if the intended checkout is absent or ambiguous', async () => {
  const { session, interpret, member, snapshot, send, repositories } = setup();
  member.name = 'main';
  member.folder = '/other';
  const a = { ...member, id: 'one', folder: '/sdk' };
  const b = { ...a, id: 'two' };
  repositories.mockResolvedValue([{ name: 'sdk', path: '/sdk', worktrees: [] }, { name: 'other', path: '/other', worktrees: [] }]);
  const request = call('message', { agent: 'main', repository: 'sdk', text: 'Run tests' });
  interpret.mockResolvedValueOnce([call('agents')]).mockResolvedValue([request]);
  expect(await session.run('List agents')).toContain('Agents in Mobile — other main');
  await session.run('Ask sdk main to run tests');
  snapshot.agents.push(a, b);
  await session.run('Now ask sdk main');
  interpret.mockResolvedValue([call('message', { ...request, agent: member.id })]);
  await session.run('Try again');
  expect(send).not.toHaveBeenCalled();
});

it('drops deleted Missions and archived agents from follow-ups and refuses stale targets', async () => {
  const { session, interpret, member, snapshot, send } = setup();
  const mission = createMission(snapshot, {
    teamId: member.teamId, outcome: '300 tickets', orchestratorMemberId: member.id, workflowType: 'shapeAndShipFeature',
  });
  interpret.mockResolvedValueOnce([call('missions')])
    .mockResolvedValueOnce([call('openMission', { mission: mission.outcome })])
    .mockResolvedValueOnce([call('missions')])
    .mockResolvedValueOnce([call('openAgent', { agent: member.name! })])
    .mockResolvedValueOnce([call('message', { agent: member.id, text: 'Hello' })]);
  expect(await session.run('Which Missions?')).toContain('Mission “300 tickets”');
  expect(await session.run('Open that Mission')).toContain('300 tickets');
  deleteMission(snapshot, { id: mission.id, revision: mission.revision, confirmed: true, deleteWorktrees: false });
  expect(await session.run('Which Missions remain?')).toContain('No Missions');
  const afterDelete = interpret.mock.calls[2]![1];
  expect(afterDelete).not.toContain('300 tickets');
  expect(afterDelete).not.toContain(mission.id);
  await session.run('Open Sam');
  closeAgentInSnapshot(snapshot, member.id);
  await session.run('Ask him again');
  const afterClose = interpret.mock.calls[4]![1];
  expect(JSON.parse(afterClose).current.agents).toEqual([expect.objectContaining({ id: snapshot.agents[0]!.id })]);
  expect(afterClose).not.toContain(member.id);
  expect(send).not.toHaveBeenCalled();
});

it('pins the implicit agent at request entry and rejects a vanished selection', async () => {
  const { session, view, snapshot, member, repositories, interpret, send, mission } = setup();
  const original = { surface: 'agent', workspaceId: member.teamId!, agentId: member.id };
  view.mockReturnValue(original);
  repositories.mockImplementationOnce(async () => {
    view.mockReturnValue({ ...original, agentId: snapshot.agents[1]!.id });
    return [];
  });
  interpret.mockResolvedValue([call('message', { text: 'Hello' })]);
  await session.run('Tell this agent hello');
  expect(JSON.parse(interpret.mock.calls[0]![1]).current.agentId).toBe(member.id);
  expect(send).toHaveBeenCalledWith(member.id, 'Hello');
  view.mockReturnValue(original);
  repositories.mockImplementationOnce(async () => { closeAgentInSnapshot(snapshot, member.id); return []; });
  await session.run('Repeat');
  expect(send).toHaveBeenCalledOnce();
  interpret.mockResolvedValueOnce([call('startMission', { text: 'Test the change' })]);
  await session.run('Start a Mission with this agent');
  expect(mission).not.toHaveBeenCalled();
});

it('reports the new workspace, agent and Mission after ordered navigation', async () => {
  const { session, snapshot, member, interpret, send } = setup();
  snapshot.teams.push({ id: 'design', name: 'Design', agentIds: ['a', 'b'], activeAgentId: 'b' });
  snapshot.agents.push({ ...member, id: 'a', teamId: 'design' }, { ...member, id: 'b', name: 'Alex', teamId: 'design' });
  const mission = createMission(snapshot, { teamId: member.teamId!, outcome: 'Launch', orchestratorMemberId: member.id, workflowType: 'shapeAndShipFeature' });
  interpret.mockResolvedValue([call('switchWorkspace', { workspace: 'Design' }), call('context'), call('message', { text: 'Hi' }),
    call('openAgent', { workspace: 'Mobile', agent: 'Sam' }), call('context'),
    call('openMission', { mission: mission.outcome }), call('context')]);
  const lines = (await session.run('Navigate')).split('\n');
  expect(lines[1]).toContain('Workspace Design · Alex');
  expect(send).toHaveBeenCalledExactlyOnceWith('b', 'Hi');
  expect(lines[4]).toContain('Sam');
  expect(lines[6]).toContain('Launch');
  expect(lines[6]).not.toContain('Sam');
});

it('uses remote review choices and refuses dispatch after a catalog race', async () => {
  const { session, snapshot, member, interpret, review, models } = setup();
  member.remoteConnectionId = 'box';
  member.status = { type: 'idle' };
  snapshot.providerConnections = [];
  snapshot.remoteConnections.connections = [{ id: 'box', name: 'Box', host: 'box', kind: 'ssh', status: 'ready',
    createdAt: '', updatedAt: '', providerConnections: [{ provider: member.provider, connected: true, installed: true, checking: false }] }];
  interpret.mockResolvedValue([call('review', { agent: member.id, engine: member.provider, model: 'small' })]);
  const catalog = [{ id: 'm', model: 'small', displayName: 'Small' }];
  models.mockResolvedValue(catalog);
  await session.run('Review Sam');
  expect(models).toHaveBeenCalledWith(null, member.provider, 'box');
  expect(JSON.parse(interpret.mock.calls[0]![1]).current.agents[0].engines).toEqual([member.provider]);
  expect(review).toHaveBeenCalledOnce();
  models.mockImplementationOnce(async () => { member.status = { type: 'working' }; return catalog; });
  await session.run('Review Sam');
  member.status = { type: 'idle' };
  models.mockImplementationOnce(async () => { member.folder = '/different-checkout'; return catalog; });
  await session.run('Review Sam');
  models.mockImplementationOnce(async () => { member.remoteConnectionId = 'other'; return catalog; });
  await session.run('Review Sam');
  expect(review).toHaveBeenCalledOnce();
});

it('accepts an exact checkout after alias ambiguity and never targets a detached worktree by its directory suffix', async () => {
  const { session, snapshot, repositories, interpret, member, send } = setup();
  member.folder = '/app-main';
  member.workspace = { kind: 'git', branch: null, repositoryName: 'app', folder: member.folder,
    repositoryRoot: member.folder, primaryWorktreeRoot: '/app', isLinkedWorktree: true, updatedAt: '' };
  repositories.mockResolvedValue(['app', 'app-fork'].map(name => ({ name, path: '/' + name, remoteIdentity: 'example.org/org/app',
    worktrees: [{ name: 'main', path: '/app-main' }] })));
  interpret.mockResolvedValueOnce([call('message', { repository: 'app', agent: 'main', text: 'Hello' })])
    .mockResolvedValueOnce([call('createAgent', { agent: 'Test', repository: 'app' })]);
  await session.run('Message app main');
  expect(send).not.toHaveBeenCalled();
  await session.run('Create on the app checkout');
  expect(snapshot.agents.at(-1)?.folder).toBe('/app');
});
