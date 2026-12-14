import type { BrowserAnnotation as OwnerAnnotation } from '@korus-dev/agent-ui-sdk/browser';
import type { BrowserViewportRequest as OwnerViewportRequest } from '@korus-dev/agent-ui-sdk/browser';
export type { BrowserBounds, BrowserViewportBounds, BrowserState } from '@korus-dev/agent-ui-sdk/browser';

/** Product wire identities remain compatible with released clients. */
export type BrowserAnnotation = Omit<OwnerAnnotation, 'ownerId'> & { agentId: string };
export type BrowserViewportRequest = Omit<OwnerViewportRequest, 'ownerId'> & { agentId: string };

export function annotationFromBrowserOwner({ ownerId, ...annotation }: OwnerAnnotation): BrowserAnnotation {
  return { ...annotation, agentId: ownerId };
}
export function annotationToBrowserOwner({ agentId, ...annotation }: BrowserAnnotation): OwnerAnnotation {
  return { ...annotation, ownerId: agentId };
}
export function viewportFromBrowserOwner({ ownerId, ...request }: OwnerViewportRequest): BrowserViewportRequest {
  return { ...request, agentId: ownerId };
}
export function viewportToBrowserOwner({ agentId, ...request }: BrowserViewportRequest): OwnerViewportRequest {
  return { ...request, ownerId: agentId };
}

export type WebMcpPermissions = { allSites: boolean; origins: string[] };
export type WebMcpDecision = 'deny' | 'site' | 'all';
export type WebMcpPrompt = { id: string; agentId: string; origin: string };

export function isWebMcpOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.origin === value && (url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
}
