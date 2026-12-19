import { missionSkillsForStage } from '../bundled-skills/catalog';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod/v4';
import { featureStages } from '@workspace/core/missions';
import type { AppMcpAgentCoordinator } from './agent-coordinator';
import { findingBodySchema, findingPrioritySchema, findingTitleSchema } from './finding-tool-schemas';
import { loggedToolResult, toolPlugin } from './tool-modules';

export function createMissionToolModuleProvider(coordinator: AppMcpAgentCoordinator) {
  return toolPlugin('mission',
    ({ agentId }) => {
      const mission = coordinator.missionContext(agentId);
      return mission && { agentId, stage: mission.stage };
    },
    (server, { agentId }) => registerMissionTools(server, coordinator, agentId),
    { load: 'workflow', owns: { proposedActions: true }, skills: ({ stage }) => missionSkillsForStage(stage) });
}

function registerMissionTools(
  server: McpServer,
  coordinator: AppMcpAgentCoordinator,
  callerAgentId: string,
): void {
  server.registerTool('get-mission-schedule', {
    description: 'Lead only: read approved tickets, run evidence and the durable dispatch plan revision before making scheduling decisions.',
    inputSchema: {},
  }, () => loggedToolResult('get-mission-schedule', { callerAgentId }, () => coordinator.getMissionSchedule(callerAgentId)));
  server.registerTool('set-mission-schedule', {
    description: 'Lead only: replace the bounded dispatch plan for user-approved implementation. The daemon launches workers and, in one worker per repository mode, gives later tickets of a repository to its existing worker. Ordered assignments express priority; omit tickets to hold them. Empty assignments pause new dispatch. Active runs finish unchanged. Worker completion returns to you for the next decision; a saved plan does not automatically dispatch more tickets. Dependencies and user concurrency constraints remain enforced. To retry a failed assignment, name its retryFailedRunId; each decision authorizes one attempt. Stopped work requires explicit user retry. Never advances stages or authorizes delivery. Reuse commandId only for an identical retry.',
    inputSchema: {
      commandId: z.string().trim().min(1).max(200), expectedRevision: z.number().int().nonnegative(),
      assignments: z.array(z.object({ ticketId: z.string(), ticketRevision: z.number().int().nonnegative(), retryFailedRunId: z.string().optional() })).max(200),
      maxConcurrency: z.number().int().min(1).max(20), continuationLimit: z.number().int().min(0).max(2),
    },
  }, input => loggedToolResult('set-mission-schedule', { callerAgentId }, () => coordinator.setMissionSchedule(callerAgentId, input)));
  server.registerTool('acquire-mission-commit-lock', {
    description: 'Wait for and acquire the cooperative commit lock for your parallel Mission workspace before touching the Git index. No parameters.',
    inputSchema: {},
  }, (_input, extra) => loggedToolResult('acquire-mission-commit-lock', { callerAgentId }, () => coordinator.acquireMissionCommitLock(callerAgentId, extra.signal)));
  server.registerTool('release-mission-commit-lock', {
    description: 'Release the cooperative Mission commit lock you own after completing or abandoning the staging and commit sequence. No parameters.',
    inputSchema: {},
  }, () => loggedToolResult('release-mission-commit-lock', { callerAgentId }, () => coordinator.releaseMissionCommitLock(callerAgentId)));
  server.registerTool('reopen-mission-stage', {
    description: 'Mission lead only: return to an earlier reached stage to revise requirements or add/revise tickets. Preserves existing tickets, completed work and execution history. Stop active repository workers first. This changes the authoritative stage; user approval is still required to advance Requirements, Tickets and Review.',
    inputSchema: { stage: z.enum(['requirements', 'tickets', 'implementation', 'review']) },
  }, ({ stage }) => loggedToolResult('reopen-mission-stage', { callerAgentId, stage }, () => coordinator.reopenMissionStage(callerAgentId, stage)));

  server.registerTool('set-mission-title', {
    description: 'Rename the active Mission once its intended outcome is clear. Use a concise outcome-oriented title. The active Mission and run are inferred from your authenticated agent identity.',
    inputSchema: {
      title: z.string().trim().min(1).max(200),
    },
  }, ({ title }) => loggedToolResult('set-mission-title', { callerAgentId }, () => coordinator.setMissionTitle(callerAgentId, title)));

  server.registerTool('get-mission-assignment', {
    description: 'Read your authenticated Mission implementation assignment: stable ticketId, one-based ticketNumber, exact title/body and repositoryPath. Read before editing, after compaction, and on reassignment; never infer a ticket by counting backlog entries. No parameters.',
    inputSchema: {},
  }, () => loggedToolResult('get-mission-assignment', { callerAgentId }, () => {
    const context = coordinator.missionContext(callerAgentId);
    if (!context?.assignment) throw new Error('This agent has no Mission implementation assignment.');
    return { missionId: context.missionId, runId: context.runId, assignment: context.assignment };
  }));

  server.registerTool('list-mission-artifacts', {
    description: 'List canonical artifact files already written for the active Mission. The Mission is inferred from your authenticated agent identity.',
    inputSchema: {},
  }, () => loggedToolResult('list-mission-artifacts', { callerAgentId }, () => coordinator.listMissionArtifacts(callerAgentId)));

  server.registerTool('read-mission-artifact', {
    description: 'Read a canonical artifact file from the active Mission so work can move between agents and workflow stages.',
    inputSchema: { stage: z.enum(featureStages) },
  }, ({ stage }) => loggedToolResult('read-mission-artifact', { callerAgentId, stage }, () => coordinator.readMissionArtifact(callerAgentId, stage)));

  server.registerTool('write-mission-artifact', {
    description: 'Create or revise the canonical Markdown artifact for your assigned Mission stage. Read the current revision before overwriting an existing artifact.',
    inputSchema: {
      stage: z.enum(featureStages),
      content: z.string().trim().min(1).max(500_000),
      expectedRevision: z.number().int().nonnegative().optional(),
    },
  }, input => loggedToolResult('write-mission-artifact', { callerAgentId, stage: input.stage }, () => coordinator.writeMissionArtifact(callerAgentId, input)));

  server.registerTool('upsert-mission-ticket', {
    description: 'Preserve existing tickets when revising the backlog. An unchanged ticket keeps its completion state; changing its work resets implementation. Create or revise one Mission ticket assigned to exactly one represented repository. Require verified local commits before ticket completion; never instruct the worker to skip or defer commits. Omit ticketId to create; use the returned ID to revise. Read mission-to-tickets for the stage procedure.',
    inputSchema: {
      expectedRevision: z.number().int().nonnegative().optional(),
      ticketId: z.string().regex(/^mission-ticket-[a-zA-Z0-9-]+$/).optional(),
      title: z.string().trim().min(1).max(500),
      body: z.string().trim().min(1).max(100000),
      repositoryPath: z.string().trim().min(1),
      reference: z.string().trim().min(1).max(100000).optional(),
      blockedByTicketIds: z.array(z.string().regex(/^mission-ticket-[a-zA-Z0-9-]+$/)).optional(),
    },
  }, input => loggedToolResult('upsert-mission-ticket', { callerAgentId, ticketId: input.ticketId }, () => coordinator.upsertMissionTicket(callerAgentId, input)));

  server.registerTool('submit-mission-result', {
    description: 'Submit the structured result of your active Mission stage. The Mission and run are inferred from your authenticated agent identity. This never approves a user-reviewed stage or completes a mission. For Implementation, commit all your ticket changes locally before submission, even if the ticket says not to commit; include commit SHAs in changes. If committing is blocked, report the blocker instead of submitting completion. Send only summary, ticketId and implementation { changes, tests }, using get-mission-assignment. Example: {"summary":"Done","ticketId":"mission-ticket-abc","implementation":{"changes":"Commit abc123: callback fixed","tests":"npm test: 12 passed"}}. For Review, send only summary: the concise Review result; findings stay in the ledger and the other documents are kept. Requirements and Tickets require complete artifacts. Legacy full-artifacts implementation and review calls remain supported; never combine both forms.',
    inputSchema: {
      summary: z.string().min(1).max(20000),
      ticketId: z.string().regex(/^mission-ticket-[a-zA-Z0-9-]+$/).optional(),
      implementation: z.object({ changes: z.string().trim().min(1).max(100000), tests: z.string().trim().min(1).max(100000) }).optional(),
      artifacts: z.object({
        requirements: z.object({ problem: z.string().max(100000), acceptance: z.string().max(100000) }),
        tickets: z.array(z.object({ id: z.string().regex(/^mission-ticket-[a-zA-Z0-9-]+$/).optional(), title: z.string().max(100000), body: z.string().max(100000).optional(), repositoryPath: z.string().trim().min(1).optional(), done: z.boolean(), reference: z.string().min(1).max(100000).optional(), dependsOn: z.array(z.number().int().nonnegative()).optional() })),
        implementation: z.object({ changes: z.string(), tests: z.string() }),
        review: z.object({ summary: z.string().max(100000), pullRequestUrl: z.string().max(100000) }),
      }).optional(),
    },
  }, input => loggedToolResult('submit-mission-result', { callerAgentId }, () => coordinator.submitMissionResult(callerAgentId, input)));

  // Reused workers may cache this first catalog. MissionAgentTools authorizes each finding at execution.
  server.registerTool('report-mission-review-finding', {
    description: 'Report one durable structured finding for the authenticated Mission Review stage.',
    inputSchema: {
      priority: findingPrioritySchema,
      title: findingTitleSchema,
      body: findingBodySchema,
      repositoryPath: z.string().trim().min(1).describe('Exact represented repository path affected by the finding.'),
      file: z.string().trim().min(1).optional().describe('Repository-relative file path when available.'),
      line: z.number().int().positive().optional(),
      endLine: z.number().int().positive().optional(),
    },
  }, input => loggedToolResult('report-mission-review-finding', { callerAgentId }, () => coordinator.reportMissionReviewFinding(callerAgentId, {
    priority: input.priority,
    title: input.title,
    body: input.body,
    repositoryPath: input.repositoryPath,
    ...(input.file ? { location: { file: input.file, ...(input.line ? { line: input.line } : {}), ...(input.endLine ? { endLine: input.endLine } : {}) } } : {}),
  })));

  server.registerTool('update-mission-review-finding', {
    description: 'Correct a Mission Review finding or record a verified fix with evidence for a user-authorized remediation assignment. Authorization survives turn completion and restart; new findings require Fix selected in Mission Review.',
    inputSchema: {
      findingId: z.string().trim().min(1),
      priority: findingPrioritySchema.optional(),
      title: findingTitleSchema.optional(),
      body: findingBodySchema.optional(),
      repositoryPath: z.string().trim().min(1).optional(),
      file: z.string().trim().min(1).optional(),
      line: z.number().int().positive().optional(),
      endLine: z.number().int().positive().optional(),
      status: z.literal('fixed').optional(),
      evidence: z.string().trim().min(1).max(100_000).optional(),
    },
  }, input => loggedToolResult('update-mission-review-finding', { callerAgentId, findingId: input.findingId }, () => coordinator.updateMissionReviewFinding(callerAgentId, {
    findingId: input.findingId,
    ...(input.priority ? { priority: input.priority } : {}),
    ...(input.title ? { title: input.title } : {}),
    ...(input.body ? { body: input.body } : {}),
    ...(input.repositoryPath ? { repositoryPath: input.repositoryPath } : {}),
    ...(input.file ? { location: { file: input.file, ...(input.line ? { line: input.line } : {}), ...(input.endLine ? { endLine: input.endLine } : {}) } } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(input.evidence ? { evidence: input.evidence } : {}),
  })));
}
