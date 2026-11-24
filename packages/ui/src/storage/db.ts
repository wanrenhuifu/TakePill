import Dexie, { type Table } from 'dexie';
import type { CabinetItem, FamilyProfile } from '@pillclear/shared';
import type { StoredProposal } from './action-proposals';

export interface ChatMessageRecord {
  id?: number;
  profileId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
}
export interface ConfigRecord { key: string; value: unknown; updatedAt: string; }

export class PillClearDb extends Dexie {
  profiles!: Table<FamilyProfile, string>;
  cabinetItems!: Table<CabinetItem, string>;
  chatMessages!: Table<ChatMessageRecord, number>;
  appConfig!: Table<ConfigRecord, string>;
  actionProposals!: Table<StoredProposal, string>;
  public constructor(name = 'pillclear-local') {
    super(name);
    this.version(1).stores({
      profiles: 'id, displayName',
      cabinetItems: 'id, profileId, [profileId+id]',
      chatMessages: '++id, profileId, createdAt',
      appConfig: 'key, updatedAt',
    });
    this.version(2).stores({ actionProposals: 'batch.batchId, *visibleTo' });
  }
}

export const localDb = new PillClearDb();
export const demoProposalDb = new PillClearDb('pillclear-demo-proposals');
