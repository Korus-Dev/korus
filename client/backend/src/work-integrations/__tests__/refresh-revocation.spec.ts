import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkProviderToken } from '@workspace/core/work-integration-tokens';
import { GitHubWorkProviderDriver } from '../github-driver';
import { GitLabWorkProviderDriver } from '../gitlab-driver';
import { LinearWorkProviderDriver } from '../linear-driver';
import { WorkProviderAuthorizationRevokedError, type WorkProviderDriver } from '../types';

afterEach(() => { vi.unstubAllGlobals(); });

// Only a definitive rejection of the refresh grant may end a connection; an outage or a network blip
// must leave the stored credential for the next attempt.
const token = (provider: WorkProviderToken['provider']): WorkProviderToken => ({
  provider, accessToken: 'expired', tokenType: 'Bearer', refreshToken: 'refresh', expiresAt: '2020-01-01T00:00:00.000Z', connectedAt: '2026-01-01T00:00:00.000Z',
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe.each([
  { name: 'GitHub', driver: (): WorkProviderDriver => new GitHubWorkProviderDriver('client'), provider: 'github' as const,
    revoked: () => json({ error: 'bad_refresh_token', error_description: 'The refresh token passed is incorrect or expired.' }), outage: () => json({ message: 'unavailable' }, 503) },
  { name: 'GitLab', driver: (): WorkProviderDriver => new GitLabWorkProviderDriver('client'), provider: 'gitlab' as const,
    revoked: () => json({ error: 'invalid_grant', error_description: 'The provided authorization grant is invalid.' }, 400), outage: () => json({}, 503) },
  { name: 'Linear', driver: (): WorkProviderDriver => new LinearWorkProviderDriver(() => ({ oauthClientId: 'client' })), provider: 'linear' as const,
    revoked: () => json({ error: 'invalid_grant' }, 400), outage: () => json({}, 503) },
])('$name refresh', ({ driver, provider, revoked, outage }) => {
  it('reports a rejected refresh grant as revoked', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => revoked()));
    await expect(driver().refreshToken!(token(provider))).rejects.toBeInstanceOf(WorkProviderAuthorizationRevokedError);
  });

  it('reports an outage or a network failure as transient', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => outage()));
    const failure = await driver().refreshToken!(token(provider)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(WorkProviderAuthorizationRevokedError);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    await expect(driver().refreshToken!(token(provider))).rejects.not.toBeInstanceOf(WorkProviderAuthorizationRevokedError);
  });
});
