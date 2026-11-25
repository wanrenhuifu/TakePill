import Dexie, { type Table } from 'dexie';
import type { CabinetItem, FamilyProfile, FsmState } from '@pillclear/shared';
import type { StoredProposal } from './action-proposals';

export const GUEST_CHAT_OWNER = '__pillclear_guest__';

export interface ChatSessionRecord {
  id: string;
  profileId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessageRecord {
  id?: number;
  profileId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  sessionId?: string;
  state?: FsmState;
}
export interface ConfigRecord { key: string; value: unknown; updatedAt: string; }

export class PillClearDb extends Dexie {
  profiles!: Table<FamilyProfile, string>;
  cabinetItems!: Table<CabinetItem, string>;
  chatMessages!: Table<ChatMessageRecord, number>;
  chatSessions!: Table<ChatSessionRecord, string>;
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
    this.version(3).stores({
      chatMessages: '++id, profileId, createdAt, [profileId+sessionId]',
      chatSessions: 'id, profileId',
      actionProposals: 'batch.batchId, *visibleTo, sessionId',
    }).upgrade(async tx => {
      const messages = tx.table<ChatMessageRecord, number>('chatMessages');
      const sessions = new Map<string, ChatSessionRecord>();
      await messages.toCollection().modify(message => {
        if (message.sessionId !== undefined || message.profileId === GUEST_CHAT_OWNER) return;
        let session = sessions.get(message.profileId);
        if (!session) {
          session = { id: `legacy:${message.profileId}`, profileId: message.profileId, title: '历史对话',
            createdAt: message.createdAt, updatedAt: message.createdAt };
          sessions.set(message.profileId, session);
        } else {
          if (Date.parse(message.createdAt) < Date.parse(session.createdAt)) session.createdAt = message.createdAt;
          if (Date.parse(message.createdAt) > Date.parse(session.updatedAt)) session.updatedAt = message.createdAt;
        }
        message.sessionId = session.id;
      });
      await tx.table<ChatSessionRecord, string>('chatSessions').bulkAdd([...sessions.values()]);
    });
  }
}

export const localDb = new PillClearDb();
export const demoProposalDb = new PillClearDb('pillclear-demo-proposals');
