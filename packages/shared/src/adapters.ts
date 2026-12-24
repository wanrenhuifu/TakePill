import { z } from 'zod';
import type { LocalWorkspaceBackup } from './backup';
import { EmergencyContactSchema, NonBlankTextSchema, TimestampSchema } from './identity';
import { ActiveIngredientSchema } from './medication';

export interface HttpRequest {
  readonly url: string;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export interface HttpAdapter {
  /** Return the HTTP response (including non-2xx); reject on transport errors or timeout. */
  request(request: HttpRequest): Promise<HttpResponse>;
}

export interface StorageAdapter {
  /** Load bundled read-only knowledge bytes for sql.js; there is no database write method. */
  loadDrugDatabase(): Promise<Uint8Array>;
  /** App configuration stays in client-local storage; validate the value on read. */
  readConfig(key: string): Promise<unknown>;
  writeConfig(key: string, value: unknown): Promise<void>;
  deleteConfig(key: string): Promise<void>;
}

export const MediaSourceSchema = z.enum(['CAMERA', 'GALLERY', 'FILE', 'CLIPBOARD']);
export type MediaSource = z.infer<typeof MediaSourceSchema>;
export const MAX_MEDICATION_IMAGE_EDGE_PX = 1280;
export const MedicationImageSchema = z.strictObject({
  bytes: z.instanceof(Uint8Array).refine((bytes) => bytes.length > 0, '图片不能为空'),
  mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  width: z.int().min(1).max(MAX_MEDICATION_IMAGE_EDGE_PX),
  height: z.int().min(1).max(MAX_MEDICATION_IMAGE_EDGE_PX),
});
export type MedicationImage = z.infer<typeof MedicationImageSchema>;

export interface MediaAdapter {
  readonly supportedSources: readonly MediaSource[];
  /** Return null on user cancellation; reject on capture or compression errors. */
  acquireMedicationImage(source: MediaSource): Promise<MedicationImage | null>;
}

export const DatabaseSeveritySchema = z.enum(['MAJOR', 'MODERATE', 'MINOR', 'UNKNOWN']);
export type DatabaseSeverity = z.infer<typeof DatabaseSeveritySchema>;

export interface DatabaseDrug {
  id: number;
  source: string;
  sourceId: string;
  name: string;
  normalizedName: string;
}

export interface DatabaseInteraction {
  drugAId: number;
  drugBId: number;
  severity: DatabaseSeverity;
  source: string;
  relation: string;
  sourceRecord: string;
  evidenceText: string | null;
}

export interface DatabaseMetadata {
  readonly schemaVersion: string;
  readonly databaseVersion: string;
  readonly builtAt?: string;
  readonly cleaningScriptVersion?: string;
}

export interface DatabaseReader {
  findDrugsByName(name: string): readonly DatabaseDrug[];
  findInteractions(drugAId: number, drugBId: number): readonly DatabaseInteraction[];
  getMetadata?(): DatabaseMetadata | null;
  close(): void;
}

export interface DrugDbAdapter {
  readonly kind: 'SQL_JS' | 'NATIVE_SQLITE' | 'CUSTOM';
  open(): Promise<DatabaseReader>;
  getMetadata?(): Promise<DatabaseMetadata | null>;
}

export interface WorkspaceStorageAdapter {
  loadWorkspace(): Promise<LocalWorkspaceBackup | null>;
  saveWorkspace(backup: LocalWorkspaceBackup): Promise<void>;
  clearWorkspace(): Promise<void>;
}

export const SyncProviderKindSchema = z.enum(['LOCAL_SNAPSHOT', 'WEBDAV', 'ICLOUD', 'CUSTOM']);
export type SyncProviderKind = z.infer<typeof SyncProviderKindSchema>;

export const EncryptedSyncEnvelopeSchema = z.strictObject({
  version: z.literal(1),
  algorithm: z.literal('AES-GCM'),
  kdf: z.enum(['PBKDF2', 'ARGON2ID']),
  saltBase64: NonBlankTextSchema,
  ivBase64: NonBlankTextSchema,
  ciphertextBase64: NonBlankTextSchema,
  exportedAt: TimestampSchema,
  checksumSha256: z.string().regex(/^[0-9a-f]{64}$/i),
});
export type EncryptedSyncEnvelope = z.infer<typeof EncryptedSyncEnvelopeSchema>;

export interface SyncAdapter {
  readonly kind: SyncProviderKind;
  pushEncryptedSnapshot(
    envelope: EncryptedSyncEnvelope,
    options?: { readonly signal?: AbortSignal },
  ): Promise<{ readonly remoteRevision: string; readonly syncedAt: string }>;
  pullEncryptedSnapshot(
    options?: { readonly signal?: AbortSignal },
  ): Promise<{ readonly envelope: EncryptedSyncEnvelope; readonly remoteRevision: string } | null>;
}

export const EmergencyReasonSchema = z.enum([
  'ACUTE_SYMPTOMS',
  'SUSPECTED_OVERDOSE',
  'PRESCRIPTION_REQUEST',
  'UNSUPERVISED_PRESCRIPTION_CHANGE',
]);

export const EmergencyHandoverCardSchema = z.strictObject({
  generatedAt: TimestampSchema,
  profileDisplayName: NonBlankTextSchema,
  reason: EmergencyReasonSchema,
  triggerSummary: NonBlankTextSchema,
  activeMedications: z.array(NonBlankTextSchema),
  allergiesSummary: NonBlankTextSchema,
  chronicConditionsSummary: NonBlankTextSchema,
  emergencyContacts: z.array(EmergencyContactSchema),
  plainTextForWeChat: NonBlankTextSchema,
});
export type EmergencyHandoverCard = z.infer<typeof EmergencyHandoverCardSchema>;

export const UncertaintyFallbackGuidanceSchema = z.strictObject({
  safestFallbackAction: NonBlankTextSchema,
  reasons: z.array(NonBlankTextSchema).min(1),
  pharmacistQuestions: z.tuple([NonBlankTextSchema, NonBlankTextSchema, NonBlankTextSchema]),
});
export type UncertaintyFallbackGuidance = z.infer<typeof UncertaintyFallbackGuidanceSchema>;

export interface EmergencyActionAdapter {
  openDialer(phoneNumber: string): Promise<void>;
  copyHandoverText(text: string): Promise<void>;
  shareHandoverCard?(card: EmergencyHandoverCard): Promise<void>;
}

export const ExternalDrugQuerySchema = z.strictObject({
  query: NonBlankTextSchema.max(200),
  region: z.enum(['CN', 'US', 'GLOBAL']).optional(),
  authorized: z.literal(true),
});
export type ExternalDrugQuery = z.infer<typeof ExternalDrugQuerySchema>;

export const ExternalDrugRecordSchema = z.strictObject({
  providerId: NonBlankTextSchema,
  sourceRecordId: NonBlankTextSchema,
  productName: NonBlankTextSchema.nullable(),
  chineseGenericName: NonBlankTextSchema.nullable(),
  ingredients: z.array(ActiveIngredientSchema),
  retrievedAt: TimestampSchema,
});
export type ExternalDrugRecord = z.infer<typeof ExternalDrugRecordSchema>;

export interface ExternalDrugSourceAdapter {
  readonly providerId: string;
  readonly supportsBrandLookup: boolean;
  readonly supportsInteractions: boolean;
  lookupBrandOrDrug(
    request: ExternalDrugQuery,
    options?: { readonly signal?: AbortSignal },
  ): Promise<readonly ExternalDrugRecord[]>;
  lookupInteractions?(
    ingredientNames: readonly string[],
    options?: { readonly signal?: AbortSignal },
  ): Promise<readonly DatabaseInteraction[]>;
}

export interface PlatformAdapters {
  readonly drugDb: DrugDbAdapter;
  readonly storage: StorageAdapter;
  readonly workspaceStorage?: WorkspaceStorageAdapter;
  readonly media: MediaAdapter;
  readonly http?: HttpAdapter;
  readonly sync?: SyncAdapter;
  readonly emergency?: EmergencyActionAdapter;
  readonly externalDrugSources?: readonly ExternalDrugSourceAdapter[];
}
