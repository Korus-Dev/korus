import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createInitialSnapshot } from '@workspace/core/snapshot-construction';
import type { AppBackendEvent } from '@workspace/core/backend-protocol/events';
import { MissionExecutionService } from '../mission-execution-service';
import { MissionService } from '../mission-service';
import { FileMissionArtifactStore } from '../mission-artifact-store';
import { missionStageSkills } from '../bundled-skills/catalog';
import { createMission } from '@workspace/core/missions';
import { applyMainEventToSnapshot } from '@workspace/core/snapshot';
import { ProviderDriverRpc } from '../driver-rpc';
import { scriptedDriver } from './support/scripted-driver';

// Approval must not replace a working or question-blocked lead's session.
it.each(['idle', 'working', 'awaitingInput', 'cancelled'] as const)(
  'preserves the Mission handoff and question lifecycle (%s)',
  async scenario => {
    const approvalState = scenario === 'cancelled' ? 'working' : scenario;
    const root = await mkdtemp(path.join(tmpdir(), 'korus-mission-handoff-'));
    const snapshot = createInitialSnapshot();
    snapshot.general.claudeCodeEnabled = true;
    snapshot.providerConnections = [{ provider: 'claude', installed: true, connected: true, checking: false }];
    snapshot.agents[0]!.provider = 'claude';
    snapshot.agents[0]!.providerDefaults = { kind: 'claude', model: 'sonnet' };
    const { driver, script, sentPrompts } = scriptedDriver('claude');
    const events: AppBackendEvent[] = [];
    const refresh = vi.spyOn(driver, 'releaseConversation');
    const artifactsStore = new FileMissionArtifactStore(async () => root);
    const rpc = new ProviderDriverRpc(new Map([['claude', driver]]));
    const service = new MissionExecutionService({
      snapshot, missions: new MissionService(snapshot, async () => {}), publish: async () => {},
      ensureMissionHome: async () => root,
      readArtifact: (id, stage) => artifactsStore.read(id, stage),
      writeArtifact: (id, stage, content) => artifactsStore.write(id, stage, content),
      validateRepository: async () => {}, refreshWorkspace: async () => {},
      createWorktree: async () => { throw new Error('No implementation worktree in this scenario'); },
      getHead: async () => { throw new Error('No Git work in this scenario'); },
      ensureStageSkills: async (_id, stage) => missionStageSkills(stage),
      refreshConversationContext: agent => rpc.refreshConversationContext(agent),
      continueStage: async (id, prompt) => {
        const agent = snapshot.agents.find(candidate => candidate.id === id)!;
        agent.providerSession = (await driver.sendPrompt(agent, prompt)).providerSession;
      },
      startRemediation: async () => { throw new Error('No review in this scenario'); },
      interrupt: agent => driver.interrupt(agent),
    });
    const completions: Promise<void>[] = [];
    driver.onEvent(event => {
      const fullEvent = { ...event, seq: events.length + 1, occurredAt: new Date().toISOString() };
      events.push(fullEvent);
      applyMainEventToSnapshot(snapshot, fullEvent);
    });
    const current = () => snapshot.missions![0]!;
    const sessionId = 'mission-handoff-session';
    const session = { kind: 'claude' as const, conversationId: sessionId, transport: 'stdio' as const };
    const status = (agentId: string, type: 'idle' | 'working' | 'awaitingInput') =>
      script.emit({ agentId, provider: 'claude', type: 'agent.statusChanged', payload: { type } });
    script.on('sendPrompt', ({ id }: { id: string }) => {
      status(id, 'working');
      return { providerSession: session, turnId: current().stage };
    });
    script.on('interrupt', ({ id }: { id: string }) => { status(id, 'idle'); return { providerSession: session }; });
    try {
      const mission = createMission(snapshot, {
        outcome: 'Configuration choices', workflowType: 'shapeAndShipFeature',
        teamId: snapshot.teams[0]!.id, orchestratorMemberId: snapshot.agents[0]!.id,
      });
      await service.execute({ action: 'run', id: mission.id, revision: mission.revision });
      await service.waitForLaunches();
      const requirementsRun = current().execution!.runs[0]!;
      const lead = snapshot.agents.find(agent => agent.id === requirementsRun.workerId)!;
      lead.providerSession = (await driver.sendPrompt(lead, 'Shape the requirements')).providerSession;
      const completeTurn = async (turn: string) => {
        status(lead.id, 'idle');
        await service.agentFinished(lead.id, turn);
        await service.waitForLaunches();
      };
      await service.writeArtifact(lead.id, { stage: 'requirements', content: '# Requirements\nChoose configuration.' });
      const artifacts = structuredClone(current().artifacts);
      artifacts.requirements = { problem: 'Configuration choices', acceptance: 'The user can settle open choices' };
      await service.submit(lead.id, { summary: 'Ready for approval', artifacts });

      const identity = { agentId: lead.id, conversationId: sessionId, provider: 'claude' as const };
      const ask = (id: string) => {
        script.emit({ ...identity, type: 'agentRequest.created', payload: { request: {
          id, conversationId: sessionId, kind: 'question', question: { itemId: id, delivery: 'tool', blocking: true,
            questions: [{ id: 'config', header: 'Config', question: 'Which configuration?', isOther: true, isSecret: false, options: null }] },
        } } });
        status(lead.id, 'awaitingInput');
      };
      const answer = async (id: string) => {
        const outcome = { kind: 'answered' as const, answers: { config: { answers: ['Local'] } } };
        await driver.respondToAgentRequest({ agentId: lead.id, id, outcome });
        expect(script.calls('respondToAgentRequest').at(-1)?.args[0]).toMatchObject({ id, outcome });
        script.emit({ ...identity, type: 'agentRequest.resolved', payload: { id, outcome } });
        status(lead.id, 'working');
      };
      if (approvalState === 'awaitingInput') ask('requirements-question');
      if (approvalState === 'idle') await completeTurn('requirements');

      await service.execute({
        id: current().id, revision: current().revision, action: 'accept', runId: requirementsRun.id,
      });
      await service.waitForLaunches();
      expect(current().stage).toBe('tickets');
      if (approvalState !== 'idle') {
        // Read the queued run after acceptance: approval does not
        // release the lead or submit the next stage while its old turn is live.
        expect(current().execution!.runs.at(-1)).toMatchObject({ stage: 'tickets', status: 'preparing', workerId: lead.id });
        expect(lead.status.type).toBe(approvalState);
        expect(sentPrompts()).toHaveLength(1);
        expect(refresh).not.toHaveBeenCalled();
        if (approvalState === 'awaitingInput') await answer('requirements-question');
        if (scenario === 'cancelled') {
          await service.execute({ action: 'cancel', id: current().id, revision: current().revision, runId: current().execution!.runs.at(-1)!.id });
          expect(script.calls('interrupt')).toHaveLength(1);
          await service.waitForLaunches();
          expect(current().execution!.runs.at(-1)!.status).toBe('cancelled');
          expect(sentPrompts()).toHaveLength(1);
          expect(lead.status.type).toBe('idle');
          return;
        }
        await completeTurn('requirements');
      }

      await vi.waitFor(() => expect(sentPrompts()).toHaveLength(2));
      expect(current().execution!.runs.at(-1)).toMatchObject({ stage: 'tickets', status: 'running', workerId: lead.id });
      expect(refresh).toHaveBeenCalledExactlyOnceWith(lead.id);
      expect(script.calls('loadConversation')[0]?.args[0]).toMatchObject({ id: lead.id, providerSession: session });
      expect(sentPrompts()[1]).toMatchObject({ agent: { id: lead.id, providerSession: session }, prompt: expect.stringContaining('Tickets stage') });
      expect(service.developerInstructionsForAgent(lead.id)).toContain('mission-to-tickets');
      ask('tickets-question');
      expect(events).toContainEqual(expect.objectContaining({ type: 'agentRequest.created', agentId: lead.id, payload: { request: expect.objectContaining({ id: 'tickets-question', kind: 'question' }) } }));
      expect(lead.status.type).toBe('awaitingInput');
      await answer('tickets-question');
      await completeTurn('tickets');
      expect(lead.status.type).toBe('idle');
    } finally {
      try {
        const evidenceDir = process.env.MISSION_HANDOFF_EVIDENCE_DIR;
        if (evidenceDir) {
          await mkdir(evidenceDir, { recursive: true });
          await writeFile(path.join(evidenceDir, `${scenario}.json`), JSON.stringify({ mission: current(), events, inputs: sentPrompts() }, null, 2));
        }
      } finally {
        await driver.close();
        await rm(root, { recursive: true, force: true });
      }
    }
  },
);
