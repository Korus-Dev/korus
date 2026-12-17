import type { WorkProviderKind } from './contracts';

export type WorkProviderToken = {
  provider: WorkProviderKind;
  accessToken: string;
  tokenType: string;
  scope?: string;
  expiresAt?: string;
  refreshToken?: string;
  refreshTokenExpiresAt?: string;
  accountLabel?: string;
  connectedAt: string;
  /** A copy borrowed from the computer that connected it, which alone refreshes it and pushes the result. */
  delegated?: boolean;
};

export interface WorkIntegrationTokenStore {
  canStoreTokens(): boolean | Promise<boolean>;
  delete(provider: WorkProviderKind): Promise<void>;
  get(provider: WorkProviderKind): Promise<WorkProviderToken | null>;
  set(token: WorkProviderToken): Promise<void>;
}
