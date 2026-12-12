import Dexie from 'dexie';
import { demoProposalDb, GUEST_CHAT_OWNER, localDb, TakePillDb } from './db';

/** Databases created before the PillClear → TakePill rename. */
export const LEGACY_LOCAL_DB_NAME = 'pillclear-local';
export const LEGACY_DEMO_DB_NAME = 'pillclear-demo-proposals';
const LEGACY_GUEST_OWNER = '__pillclear_guest__';

/** Every store the current schema owns; all must be empty before importing a legacy database. */
export const MIGRATED_TABLES = [
  'profiles',
  'cabinetItems',
  'chatMessages',
  'chatSessions',
  'appConfig',
  'actionProposals',
] as const;

type UnknownRow = Record<string, unknown>;

export interface MigrationTable {
  count(): Promise<number>;
  toArray(): Promise<UnknownRow[]>;
  bulkPut(items: UnknownRow[]): Promise<unknown>;
  clear(): Promise<void>;
}

export interface MigrationDatabase {
  table(name: string): MigrationTable;
  delete(): Promise<void>;
}

function remapLegacyGuest(value: unknown): unknown {
  if (typeof value === 'string') return value === LEGACY_GUEST_OWNER ? GUEST_CHAT_OWNER : value;
  if (Array.isArray(value)) return value.map(remapLegacyGuest);
  if (value === null || typeof value !== 'object') return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapLegacyGuest(item)]));
}

async function isEmpty(database: MigrationDatabase): Promise<boolean> {
  for (const name of MIGRATED_TABLES) {
    if ((await database.table(name).count()) > 0) return false;
  }
  return true;
}

/**
 * Moves one legacy database into an empty current database, then deletes the legacy copy.
 * Returns false without touching either database when the current one already has data.
 */
export async function copyLegacyDatabase(legacy: MigrationDatabase, target: MigrationDatabase): Promise<boolean> {
  if (!(await isEmpty(target))) return false;

  const rows = new Map<string, UnknownRow[]>();
  for (const name of MIGRATED_TABLES) {
    const stored = await legacy.table(name).toArray();
    rows.set(name, stored.map(row => remapLegacyGuest(row) as UnknownRow));
  }

  try {
    for (const name of MIGRATED_TABLES) {
      const stored = rows.get(name)!;
      if (stored.length > 0) await target.table(name).bulkPut(stored);
    }
  } catch (error) {
    // The target was verified empty, so clearing it cannot remove user data.
    await Promise.allSettled(MIGRATED_TABLES.map(name => target.table(name).clear()));
    throw error;
  }

  await legacy.delete();
  return true;
}

export interface LegacyMigrationResult {
  readonly migrated: readonly string[];
}

/** The optional tab preference used to restore a demo on reload. */
export function readDemoSessionId(): string | null {
  try {
    return sessionStorage.getItem('takepill-action-demo');
  } catch {
    // Browsers that block session storage cannot restore a previous demo.
    return null;
  }
}

/** On a restored demo, defer even probing the family database until formal startup. */
export async function migrateLegacyStorage(scope: 'all' | 'demo' = 'all'): Promise<LegacyMigrationResult> {
  const migrated: string[] = [];
  const targets = [
    [LEGACY_LOCAL_DB_NAME, localDb],
    [LEGACY_DEMO_DB_NAME, demoProposalDb],
  ] as const;

  for (const [name, target] of targets) {
    if (scope === 'demo' && name !== LEGACY_DEMO_DB_NAME) continue;
    if (!(await Dexie.exists(name))) continue;
    const legacy = new TakePillDb(name);
    try {
      const copied = await copyLegacyDatabase(
        legacy as unknown as MigrationDatabase,
        target as unknown as MigrationDatabase,
      );
      if (copied) migrated.push(name);
    } finally {
      legacy.close();
    }
  }

  return { migrated };
}
