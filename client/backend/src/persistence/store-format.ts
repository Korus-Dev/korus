import { product } from '@workspace/core/product';
import backendPackage from '../../package.json';

// Schema 2: agent provider fields are stored as `provider*` instead of `backend*`.
export const storeSchemaVersion = 2;
// Mixed-host teams require a reader that retains remote links and collaboration authority.
// Schema 7: Mission documents live in `mission-documents`, not in roster.json.
// Schema 8: each design lives in `designs/<id>.json`, run logs in `automations/<id>.json`, and each agent keeps its
// own subagents.
export const rosterSchemaVersion = 8;
/** The oldest roster this build reads: 0.60.0 first wrote it, and 0.62 is the last release that upgrades older ones. */
export const rosterSchemaFloor = 8;
const storeWrittenBy = `daemon ${backendPackage.version}`;

export class StoreFormatError extends Error {
  /**
   * `file` is the file that could not be read, relative to the home; absent when the roster is at fault. `newer`
   * says a newer build wrote it, rather than it being damaged.
   */
  constructor(message: string, readonly file?: string, readonly newer = false) {
    super(message);
    this.name = 'StoreFormatError';
  }
}

export type StoreEnvelope = {
  schemaVersion: number;
  writtenBy?: string;
  data: unknown;
};

export function serializeStoreFile(data: unknown, schemaVersion = storeSchemaVersion): string {
  return `${JSON.stringify({ schemaVersion, writtenBy: storeWrittenBy, data }, null, 2)}\n`;
}

/** Parses a store file and refuses anything this build cannot safely read or rewrite. */
export function parseStoreFile(file: string, text: string, supportedVersion = storeSchemaVersion): StoreEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new StoreFormatError(`${file} is not valid JSON (${error instanceof Error ? error.message : String(error)}). Restore it from the backups folder.`, file);
  }
  if (!isRecord(parsed) || !Number.isInteger(parsed.schemaVersion) || (parsed.schemaVersion as number) < 1 || !('data' in parsed)) {
    throw new StoreFormatError(`${file} has no valid schemaVersion and data. Restore it from the backups folder.`, file);
  }
  const schemaVersion = parsed.schemaVersion as number;
  const writtenBy = typeof parsed.writtenBy === 'string' ? parsed.writtenBy : undefined;
  if (schemaVersion > supportedVersion) {
    throw new StoreFormatError(`${file} uses schema ${schemaVersion}${writtenBy ? ` written by ${writtenBy}` : ''}; this build (${storeWrittenBy}) supports up to schema ${supportedVersion}. Update ${product.name}; this build will not rewrite the file.`, file, true);
  }
  return { schemaVersion, ...(writtenBy ? { writtenBy } : {}), data: parsed.data };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
