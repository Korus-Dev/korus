import { agentDisplayName } from '@workspace/core/agent-display';
import type { Agent, AppSnapshot, SourceRepository } from '@workspace/core/contracts';
import { product } from '@workspace/core/product';

export type PilotView = {
  surface: string;
  workspaceId: string | null;
  agentId: string | null;
  missionId?: string;
  panel?: string;
};

function spokenKey(name: string) {
  return name.toLowerCase().replace(/[\s._‐‑–—-]/gu, '');
}

function repositoryNames(repo: SourceRepository) {
  const remote = repo.remoteIdentity?.split('/');
  return [repo.name, remote?.at(-1), remote?.slice(1).join('/'), repo.remoteIdentity]
    .filter((label): label is string => Boolean(label));
}

const productAliases = ['Chorus', 'Kours', product.slug.split('').join('-')];

export function repositoryContext(repo: SourceRepository) {
  const productRepo = repositoryNames(repo).some(name => spokenKey(name) === spokenKey(product.slug));
  return { name: repo.name, remote: repo.remoteIdentity, spokenAs: productRepo ? productAliases : undefined };
}

export function resolveRepository(repos: SourceRepository[] | null, name: string) {
  if (!repos) throw new Error('Could not load repositories. Check your source folder in Settings.');
  if (!repos.length) throw new Error('No Git repositories found. Check your source folder in Settings.');
  const key = spokenKey(name);
  const matches = repos.filter(repo => {
    const labels = [...repositoryNames(repo), ...(repositoryContext(repo).spokenAs ?? [])];
    return labels.some(label => spokenKey(label) === key);
  });
  if (matches.length === 1) return matches[0]!;
  const choices = (matches.length ? matches : repos).slice(0, 5).map(repo => repo.name);
  throw new Error('Which repository? ' + choices.join(', '));
}

// Only describe visible entities. Local paths, raw origin URLs, and pane contents stay in the renderer.
export function pilotContext(snapshot: AppSnapshot, view: PilotView, agents: Agent[], repos: SourceRepository[]) {
  const team = snapshot.teams.find(item => item.id === view.workspaceId);
  const agent = agents.find(item => item.id === view.agentId && item.teamId === team?.id);
  const mission = snapshot.missions?.find(item => item.id === view.missionId && item.teamId === team?.id);
  const repo = agent && !agent.remoteConnectionId ? repos.find(item =>
    item.path === agent.folder || item.worktrees.some(tree => tree.path === agent.folder)) : undefined;
  const git = agent?.workspace?.kind === 'git' ? agent.workspace : undefined;
  return {
    ...view, workspace: team?.name ?? null, agent: agent ? agentDisplayName(agent) : null,
    mission: mission?.outcome, stage: mission?.stage,
    repository: repo?.name ?? git?.repositoryName,
    branch: agent && (snapshot.agentGitStatuses[agent.id]?.branch ?? git?.branch
      ?? repo?.worktrees.find(tree => tree.path === agent.folder)?.name),
    status: agent?.status.type, engine: agent?.provider, remote: agent ? Boolean(agent.remoteConnectionId) : undefined,
  };
}
