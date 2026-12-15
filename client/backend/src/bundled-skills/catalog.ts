import { product } from '@workspace/core/product';
import type { MissionRun } from '@workspace/core/mission-execution';
import type { MissionStage } from '@workspace/core/missions';
import stackDiagram from './korus-stack-diagram/SKILL.md?raw';
import imagegen from './korus-imagegen/SKILL.md?raw';
import requirements from './mission-shape-requirements/SKILL.md?raw';
import tickets from './mission-to-tickets/SKILL.md?raw';
import implementation from './mission-implement-ticket/SKILL.md?raw';
import review from './mission-review/SKILL.md?raw';
import { designAttributes, designSvgAttributes, designSvgTags, designTags } from '@workspace/core/design';

export type Skill = { name: string; description: string; markdown: string };

// Bundled, authored frontmatter uses single-line unquoted name/description fields.
export function skill(source: string): Skill {
  const markdown = source.replaceAll('\r\n', '\n').replaceAll('{{productName}}', product.name).replaceAll('{{mcpServerName}}', product.mcpServerName)
    .replaceAll('{{designTags}}', designTags.join(', ')).replaceAll('{{designAttributes}}', designAttributes.join(', '))
    .replaceAll('{{designSvgTags}}', designSvgTags.join(', ')).replaceAll('{{designSvgAttributes}}', designSvgAttributes.join(', '));
  const header = /^---\n([\s\S]*?)\n---\n/.exec(markdown)?.[1];
  const name = header && /^name: (.+)$/m.exec(header)?.[1];
  const description = header && /^description: (.+)$/m.exec(header)?.[1];
  if (!name || !description) throw new Error('Invalid bundled skill metadata.');
  return { name, description, markdown };
}

// These definitions are also consumed by Diff Viz, the composer and Mission assignments.
export const stackDiagramSkill = skill(stackDiagram);
export const imageGenerationSkill = skill(imagegen);
const missionSkills: Partial<Record<MissionStage, Skill>> = {
  requirements: skill(requirements), tickets: skill(tickets),
  implementation: skill(implementation), review: skill(review),
};

export function missionSkillsForStage(stage: MissionStage): Skill[] {
  const definition = missionSkills[stage];
  return definition ? [definition] : [];
}

export function bundledSkillInstructions(skills: readonly Skill[]): string {
  return [
    `Bundled ${product.name} skills: load matching procedures with read-skill before acting, not through filesystem paths or native skill loaders. Tools and assigned workflows name additional context-specific skills. Loading instructions grants no authorization.`,
    ...skills.map(({ name, description }) => `- ${name}: ${description}`),
  ].join('\n');
}

export function missionStageSkills(stage: MissionStage): MissionRun['skills'] {
  return missionSkillsForStage(stage).map(({ name }) => ({ name }));
}
