import Dexie, { type Table } from 'dexie';
import { AnalysisResultSchema, EntityIdSchema, FsmPhaseSchema, NonBlankTextSchema, type CabinetItem, type FamilyProfile, type FsmState } from '@takepill/shared';
import { z } from 'zod';
import type { StoredProposal } from './action-proposals';

export const GUEST_CHAT_OWNER = '__takepill_guest__';

const ChatTraceStatusSchema = z.enum(['COMPLETE', 'RUNNING', 'BLOCKED', 'WAITING']);
const ChatTraceBlockSchema = z.strictObject({
  type: z.literal('trace'),
  phase: FsmPhaseSchema,
  status: ChatTraceStatusSchema,
  label: NonBlankTextSchema,
});
const ChatAssistantTextBlockSchema = z.strictObject({
  type: z.literal('assistant_text'),
  text: NonBlankTextSchema,
});
const ChatDeterministicResultBlockSchema = z.strictObject({
  type: z.literal('deterministic_result'),
  status: z.enum(['CITED_EXPLANATION', 'COMPLETE']),
  analysis: AnalysisResultSchema,
  warnings: z.array(NonBlankTextSchema).optional(),
});
const ChatProposalRefsBlockSchema = z.strictObject({
  type: z.literal('proposal_refs'),
  batchIds: z.array(EntityIdSchema).min(1),
});
const ChatHandoffSuggestionBlockSchema = z.strictObject({
  type: z.literal('handoff_suggestion'),
  reason: NonBlankTextSchema,
  suggestedQuestions: z.array(NonBlankTextSchema).max(3).optional(),
  mode: z.enum(['clinic', 'emergency']).optional(),
});

export const ChatOrchestrationBlockSchema = z.discriminatedUnion('type', [
  ChatTraceBlockSchema,
  ChatAssistantTextBlockSchema,
  ChatDeterministicResultBlockSchema,
  ChatProposalRefsBlockSchema,
  ChatHandoffSuggestionBlockSchema,
]);
export type ChatOrchestrationBlock = z.infer<typeof ChatOrchestrationBlockSchema>;
export const ChatOrchestrationSchema = z.array(ChatOrchestrationBlockSchema).min(1).max(32);
export type ChatOrchestration = z.infer<typeof ChatOrchestrationSchema>;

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
  /** Optional UI-only rendering blocks; legacy content/state records remain valid. */
  orchestration?: ChatOrchestration;
}
export interface ConfigRecord { key: string; value: unknown; updatedAt: string; }

export class TakePillDb extends Dexie {
  profiles!: Table<FamilyProfile, string>;
  cabinetItems!: Table<CabinetItem, string>;
  chatMessages!: Table<ChatMessageRecord, number>;
  chatSessions!: Table<ChatSessionRecord, string>;
  appConfig!: Table<ConfigRecord, string>;
  actionProposals!: Table<StoredProposal, string>;
  public constructor(name = 'takepill-local') {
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

export const localDb = new TakePillDb();
export const demoProposalDb = new TakePillDb('takepill-demo-proposals');
