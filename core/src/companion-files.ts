import type { AgentFilePreviewResult } from './contracts/workspace';

/** A transcript target, resolved by the agent's owning daemon. */
export type CompanionFileInput = { path: string; action?: 'read' | 'edit' | 'create'; turnId?: string; line?: number; videoOffset?: number };
export const maxVideoPreviewBytes = 256 * 1024 * 1024;
export function videoMimeType(path: string) {
  if (/\.(mp4|m4v)$/i.test(path)) return 'video/mp4';
  if (/\.mov$/i.test(path)) return 'video/quicktime';
  if (/\.webm$/i.test(path)) return 'video/webm';
  return undefined;
}

export type CompanionFilePreview = {
  path: string;
  video?: { data: string; nextOffset: number; size: number; version: string };
  /** Source is the current file, independently of a historical turn's patch. */
  source: AgentFilePreviewResult | null;
  diff: string | null;
  diffScope: 'turn' | 'uncommitted';
  diffUnavailable?: boolean;
};
