import { expect, it, vi } from 'vitest';
import { createInitialSnapshot } from '@workspace/core/snapshot';
import type { PilotCall } from '@workspace/core/pilot';
import { PilotSession, type PilotHost } from '../pilot-session';

function call(tool: PilotCall['tool'], fields: Partial<PilotCall> = {}): PilotCall {
  return { tool, workspace: '', agent: '', repository: '', mission: '', engine: '', model: '', text: '', ...fields };
}

function setup() {
  const snapshot = createInitialSnapshot();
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
  const session = new PilotSession({
    snapshot: () => snapshot, selected: () => null, interpret, cancel, send,
    repositories: async () => [{ name: 'website', path: '/website', worktrees: [] }],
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
    openAgent: open, openTeam: vi.fn(), settings: vi.fn(), review, models,
    createMission: mission, openMission: vi.fn(), lead: async () => 'lead', update: vi.fn(),
  });
  return { member, snapshot, session, interpret, send, open, cancel, mission, review, models };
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
  send.mockRejectedValueOnce(new Error('Offline'));
  expect(await session.run('Open Sam and ask for an update')).toContain('Offline');
  expect(open).toHaveBeenCalledWith({ teamId: member.teamId, agentId: member.id });
  expect(send).toHaveBeenCalledOnce();
});
