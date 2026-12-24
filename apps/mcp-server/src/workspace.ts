import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  analyzeCabinet,
  exceedsAuditBudget,
  MANDATORY_DISCLAIMER,
  type DatabaseReader,
} from '@takepill/core';
import {
  CabinetItemSchema,
  EntityIdSchema,
  FamilyProfileSchema,
  LocalWorkspaceBackupSchema,
  type CabinetItem,
  type FamilyProfile,
  type LocalWorkspaceBackup,
} from '@takepill/shared';
import { z } from 'zod';
import { assertAllowedSummaryViewTarget, resolveSummaryViewPath, resolveWorkspacePath } from './paths.js';
import { renderCabinetSummaryMarkdown } from './views.js';

export const WorkspaceOperationSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('upsert_profile'), profile: FamilyProfileSchema }),
  z.strictObject({ op: z.literal('remove_profile'), profileId: EntityIdSchema }),
  z.strictObject({ op: z.literal('upsert_cabinet_item'), item: CabinetItemSchema }),
  z.strictObject({ op: z.literal('remove_cabinet_item'), profileId: EntityIdSchema, itemId: EntityIdSchema }),
]);
export type WorkspaceOperation = z.infer<typeof WorkspaceOperationSchema>;

export interface ReadWorkspaceResult {
  readonly exists: boolean;
  readonly sha256: string;
  readonly rawBytes: Buffer | null;
  readonly workspace: LocalWorkspaceBackup | null;
}

export async function readWorkspaceFile(filePath: string): Promise<ReadWorkspaceResult> {
  let bytes: Buffer;
  try {
    bytes = await readFile(filePath);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return { exists: false, sha256: 'MISSING', rawBytes: null, workspace: null };
    }
    throw new Error(`无法读取工作区文件 ${filePath}：${error instanceof Error ? error.message : String(error)}`);
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error(`工作区文件 ${filePath} 不是有效的 JSON，已中止操作且未修改原文件。`);
  }
  const parsed = LocalWorkspaceBackupSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`工作区文件 ${filePath} 不符合 TakePill 备份格式，已中止操作且未修改原文件。`);
  }
  return { exists: true, sha256, rawBytes: bytes, workspace: parsed.data };
}

interface PendingPatch {
  readonly token: string;
  readonly workspacePath: string;
  readonly summaryViewPath: string | null;
  readonly expectedSha256: string;
  readonly nextJson: string;
  readonly nextSha256: string;
  readonly profilesCount: number;
  readonly cabinetItemsCount: number;
  readonly expiresAtMs: number;
}

export interface PreviewPatchInput {
  readonly workspacePath?: string | undefined;
  readonly summaryViewPath?: string | null | undefined;
  readonly operations: readonly WorkspaceOperation[];
  readonly createIfMissing?: boolean | undefined;
  readonly db: DatabaseReader | null;
  readonly now?: string | undefined;
}

export interface ApplyPatchInput {
  readonly workspacePath?: string | undefined;
  readonly confirmationToken: string;
  readonly expectedSha256: string;
  readonly userConfirmed: boolean;
  readonly summaryViewPath?: string | null | undefined;
}

function describeCabinetItem(item: CabinetItem): string {
  const name = item.productName ?? item.chineseGenericName ?? item.id;
  const freq = item.frequency.kind === 'DAILY'
    ? `每日 ${item.frequency.dosesPerDay} 次`
    : item.frequency.kind === 'AS_NEEDED'
      ? `按需${item.frequency.maxDosesPerDay !== null ? `（每日最多 ${item.frequency.maxDosesPerDay} 次）` : ''}`
      : '频次未填写';
  const ingredients = item.ingredients
    .map((ing) => `${ing.labelName ?? ing.inn ?? ing.rxcui ?? '未知成分'}${ing.dosePerIntake ? ` ${ing.dosePerIntake.amount}${ing.dosePerIntake.unit}` : ''}`)
    .join('、');
  return `${name}（${ingredients || '成分未填写'} · ${freq} · ${item.status ?? 'ACTIVE'}）`;
}

export interface WorkspacePatchManagerOptions {
  readonly ttlMs?: number;
  readonly maxPending?: number;
  readonly persistPendingFile?: boolean;
}

function pendingFilePathFor(workspacePath: string): string {
  return join(dirname(workspacePath), '.pending-patches.json');
}

const inProcessWorkspaceQueues = new Map<string, Promise<unknown>>();
const LOCK_RETRY_MS = 25;
const LOCK_TIMEOUT_MS = 3_000;
const STALE_LOCK_MS = 30_000;

async function withWorkspaceLock<T>(workspacePath: string, fn: () => Promise<T>): Promise<T> {
  const prev = inProcessWorkspaceQueues.get(workspacePath) ?? Promise.resolve();
  let releaseQueue!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });
  const tail = prev.then(() => gate, () => gate);
  inProcessWorkspaceQueues.set(workspacePath, tail);

  await prev.catch(() => undefined);
  const lockPath = `${workspacePath}.lock`;
  let handle: FileHandle | null = null;
  try {
    await mkdir(dirname(workspacePath), { recursive: true });
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    while (!handle) {
      try {
        handle = await open(lockPath, 'wx');
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST') {
          throw error;
        }
        try {
          const st = await stat(lockPath);
          if (Date.now() - st.mtimeMs > STALE_LOCK_MS) {
            await rm(lockPath, { force: true }).catch(() => undefined);
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error(`工作区正在被其他进程写入，等待锁超时：${workspacePath}`);
        }
        await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
      }
    }
    return await fn();
  } finally {
    if (handle) {
      await handle.close().catch(() => undefined);
      await rm(lockPath, { force: true }).catch(() => undefined);
    }
    releaseQueue();
    if (inProcessWorkspaceQueues.get(workspacePath) === tail) {
      inProcessWorkspaceQueues.delete(workspacePath);
    }
  }
}

function isValidPendingPatch(value: unknown): value is PendingPatch {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.token === 'string' &&
    typeof item.workspacePath === 'string' &&
    (item.summaryViewPath === null || typeof item.summaryViewPath === 'string') &&
    typeof item.expectedSha256 === 'string' &&
    typeof item.nextJson === 'string' &&
    typeof item.nextSha256 === 'string' &&
    typeof item.profilesCount === 'number' &&
    typeof item.cabinetItemsCount === 'number' &&
    typeof item.expiresAtMs === 'number'
  );
}

export class WorkspacePatchManager {
  private readonly secret = randomBytes(32);
  private readonly pending = new Map<string, PendingPatch>();
  private readonly ttlMs: number;
  private readonly maxPending: number;
  private readonly persistPendingFile: boolean;

  public constructor(ttlMsOrOptions: number | WorkspacePatchManagerOptions = 15 * 60_000, maxPending = 64) {
    if (typeof ttlMsOrOptions === 'object') {
      this.ttlMs = ttlMsOrOptions.ttlMs ?? 15 * 60_000;
      this.maxPending = ttlMsOrOptions.maxPending ?? 64;
      this.persistPendingFile = ttlMsOrOptions.persistPendingFile ?? false;
    } else {
      this.ttlMs = ttlMsOrOptions;
      this.maxPending = maxPending;
      this.persistPendingFile = false;
    }
  }

  public preview(input: PreviewPatchInput) {
    return this.runPreview(input);
  }

  private async runPreview(input: PreviewPatchInput) {
    if (!input.operations.length) {
      throw new Error('请至少提供一项待预览的药箱或成员变更操作。');
    }
    const operations = input.operations.map((op) => WorkspaceOperationSchema.parse(op));
    const workspacePath = resolveWorkspacePath(input.workspacePath);
    const trustedEnvView = resolveSummaryViewPath(undefined);
    const targetView = input.summaryViewPath === null
      ? null
      : resolveSummaryViewPath(input.summaryViewPath);
    if (targetView) {
      assertAllowedSummaryViewTarget(targetView, workspacePath, trustedEnvView);
    }
    const current = await readWorkspaceFile(workspacePath);
    if (!current.exists && !input.createIfMissing) {
      throw new Error(`工作区文件不存在：${workspacePath}。若要新建工作区，请在预览时传入 createIfMissing: true。`);
    }

    const base: LocalWorkspaceBackup = current.workspace ?? {
      version: 1,
      exportedAt: input.now ?? new Date().toISOString(),
      profiles: [],
      cabinetItems: [],
    };

    let profiles: FamilyProfile[] = [...base.profiles];
    let cabinetItems: CabinetItem[] = [...base.cabinetItems];
    const diff: string[] = [];
    const warnings: string[] = [];
    const touchedProfileIds = new Set<string>();

    for (const op of operations) {
      switch (op.op) {
        case 'upsert_profile': {
          const existing = profiles.find((p) => p.id === op.profile.id);
          profiles = [...profiles.filter((p) => p.id !== op.profile.id), op.profile];
          touchedProfileIds.add(op.profile.id);
          diff.push(existing
            ? `更新成员档案「${op.profile.displayName}」(${op.profile.id})`
            : `新建成员档案「${op.profile.displayName}」(${op.profile.id})`);
          break;
        }
        case 'remove_profile': {
          const existing = profiles.find((p) => p.id === op.profileId);
          if (!existing) throw new Error(`未找到要删除的成员档案：${op.profileId}`);
          const removedItems = cabinetItems.filter((item) => item.profileId === op.profileId);
          profiles = profiles.filter((p) => p.id !== op.profileId);
          cabinetItems = cabinetItems.filter((item) => item.profileId !== op.profileId);
          diff.push(`删除成员档案「${existing.displayName}」(${op.profileId})，同步移除其 ${removedItems.length} 条药箱记录`);
          break;
        }
        case 'upsert_cabinet_item': {
          if (!profiles.some((p) => p.id === op.item.profileId)) {
            throw new Error(`药箱条目 ${op.item.id} 引用的成员 ${op.item.profileId} 不存在，请先创建成员档案。`);
          }
          const existing = cabinetItems.find((item) => item.id === op.item.id);
          if (existing && existing.profileId !== op.item.profileId) {
            throw new Error(`药箱条目 ${op.item.id} 属于其他成员（${existing.profileId}），不能跨成员改写。`);
          }
          cabinetItems = [...cabinetItems.filter((item) => item.id !== op.item.id), op.item];
          touchedProfileIds.add(op.item.profileId);
          diff.push(existing
            ? `更新药箱条目 [${op.item.profileId}]：${describeCabinetItem(existing)} -> ${describeCabinetItem(op.item)}`
            : `新增药箱条目 [${op.item.profileId}]：${describeCabinetItem(op.item)}`);
          break;
        }
        case 'remove_cabinet_item': {
          const existing = cabinetItems.find((item) => item.id === op.itemId);
          if (!existing) throw new Error(`未找到要移除的药箱记录：${op.itemId}`);
          if (existing.profileId !== op.profileId) {
            throw new Error(`药箱记录 ${op.itemId} 属于其他成员，禁止跨成员移除。`);
          }
          cabinetItems = cabinetItems.filter((item) => item.id !== op.itemId);
          touchedProfileIds.add(op.profileId);
          diff.push(`移除药箱条目 [${op.profileId}]：${describeCabinetItem(existing)}（仅移除本地记录，不代表停药）`);
          break;
        }
      }
    }

    const exportedAt = input.now ?? new Date().toISOString();
    const nextWorkspace = LocalWorkspaceBackupSchema.parse({
      version: 1,
      exportedAt,
      profiles,
      cabinetItems,
    });

    const riskChanges: {
      readonly profileId: string;
      readonly beforeRisk: string | null;
      readonly afterRisk: string | null;
      readonly findingsCount: number;
      readonly note?: string;
    }[] = [];

    for (const profileId of touchedProfileIds) {
      const nextProfile = nextWorkspace.profiles.find((p) => p.id === profileId);
      if (!nextProfile) continue;
      const prevProfile = base.profiles.find((p) => p.id === profileId);
      const prevItems = base.cabinetItems.filter((item) => item.profileId === profileId && item.status !== 'STOPPED');
      const nextItems = nextWorkspace.cabinetItems.filter((item) => item.profileId === profileId && item.status !== 'STOPPED');

      if (!input.db) {
        warnings.push(`本地药库未就绪，未对成员 ${profileId} 计算变更前后风险变化。`);
        riskChanges.push({ profileId, beforeRisk: null, afterRisk: null, findingsCount: 0, note: '药库未就绪' });
        continue;
      }
      if (exceedsAuditBudget(prevItems) || exceedsAuditBudget(nextItems)) {
        warnings.push(`成员 ${profileId} 药箱超出核对上限，未自动核算风险变化。`);
        riskChanges.push({ profileId, beforeRisk: null, afterRisk: null, findingsCount: 0, note: '超出核对上限' });
        continue;
      }
      const beforeRisk = prevItems.length
        ? analyzeCabinet(profileId, prevItems, input.db, exportedAt, prevProfile).report.overallRisk
        : null;
      const afterAnalysis = nextItems.length
        ? analyzeCabinet(profileId, nextItems, input.db, exportedAt, nextProfile)
        : null;
      const afterRisk = afterAnalysis ? afterAnalysis.report.overallRisk : null;
      if (afterRisk === 'HIGH') {
        warnings.push(`成员 ${profileId} 变更后药箱存在 HIGH 高风险项：允许如实记录，但不代表可使用或推荐搭配。`);
      } else if (afterRisk === 'UNKNOWN') {
        warnings.push(`成员 ${profileId} 变更后仍存在 UNKNOWN 未知项，未知不等于安全。`);
      }
      riskChanges.push({
        profileId,
        beforeRisk,
        afterRisk,
        findingsCount: afterAnalysis?.report.findings.length ?? 0,
      });
    }

    const nextJson = JSON.stringify(nextWorkspace, null, 2);
    const nextSha256 = createHash('sha256').update(nextJson, 'utf8').digest('hex');
    const nowMs = Date.now();
    const expiresAtMs = nowMs + this.ttlMs;
    const nonce = randomUUID();
    const token = createHmac('sha256', this.secret)
      .update(`${nonce}\n${workspacePath}\n${targetView ?? ''}\n${current.sha256}\n${nextSha256}\n${expiresAtMs}`)
      .digest('hex');

    const record: PendingPatch = {
      token,
      workspacePath,
      summaryViewPath: targetView,
      expectedSha256: current.sha256,
      nextJson,
      nextSha256,
      profilesCount: nextWorkspace.profiles.length,
      cabinetItemsCount: nextWorkspace.cabinetItems.length,
      expiresAtMs,
    };

    if (this.persistPendingFile) {
      await withWorkspaceLock(workspacePath, async () => {
        const store = await this.readPendingStore(workspacePath, nowMs);
        while (store.size >= this.maxPending) {
          const oldestKey = store.keys().next().value;
          if (oldestKey !== undefined) store.delete(oldestKey);
        }
        store.set(token, record);
        await this.writePendingStore(workspacePath, store);
      });
    } else {
      this.pruneExpired(nowMs);
      if (this.pending.size >= this.maxPending) {
        const oldestKey = this.pending.keys().next().value;
        if (oldestKey !== undefined) this.pending.delete(oldestKey);
      }
      this.pending.set(token, record);
    }

    return {
      workspacePath,
      summaryViewPath: targetView,
      fileExists: current.exists,
      expectedSha256: current.sha256,
      nextSha256,
      confirmationToken: token,
      expiresAt: new Date(expiresAtMs).toISOString(),
      diff,
      riskChanges,
      warnings,
      nextSummary: {
        profilesCount: nextWorkspace.profiles.length,
        cabinetItemsCount: nextWorkspace.cabinetItems.length,
      },
      disclaimer: MANDATORY_DISCLAIMER,
    };
  }

  public async apply(input: ApplyPatchInput) {
    if (input.userConfirmed !== true) {
      throw new Error('写操作必须先获得用户明确确认（userConfirmed 必须为 true）。');
    }
    const workspacePath = resolveWorkspacePath(input.workspacePath);
    const requestedView = input.summaryViewPath === undefined
      ? undefined
      : input.summaryViewPath === null
        ? null
        : resolveSummaryViewPath(input.summaryViewPath);

    return withWorkspaceLock(workspacePath, async () => {
      const nowMs = Date.now();
      const pendingStore = this.persistPendingFile
        ? await this.readPendingStore(workspacePath, nowMs)
        : null;
      if (!pendingStore) {
        this.pruneExpired(nowMs);
      }
      const pending = pendingStore
        ? pendingStore.get(input.confirmationToken)
        : this.pending.get(input.confirmationToken);
      if (!pending) {
        throw new Error('未找到有效的确认令牌（可能已过期、已消费或属于其他进程），请重新预览变更。');
      }
      if (pending.workspacePath !== workspacePath) {
        throw new Error('目标工作区路径与预览时不一致，已拒绝写入，请重新预览。');
      }
      if (pending.expectedSha256 !== input.expectedSha256) {
        throw new Error('expectedSha256 与预览基准不一致，已拒绝写入，请重新预览。');
      }
      if (requestedView !== undefined && requestedView !== pending.summaryViewPath) {
        throw new Error('汇总视图路径与预览时不一致，已拒绝写入，请重新预览。');
      }
      const targetView = pending.summaryViewPath;

      const current = await readWorkspaceFile(workspacePath);
      if (current.sha256 !== pending.expectedSha256) {
        throw new Error('工作区文件在预览后已被修改，已拒绝覆盖，请重新读取并预览变更。');
      }

      const parsedNext = LocalWorkspaceBackupSchema.parse(JSON.parse(pending.nextJson));

      await mkdir(dirname(workspacePath), { recursive: true });
      let backupPath: string | null = null;
      if (current.exists && current.rawBytes !== null) {
        backupPath = `${workspacePath}.bak`;
        const backupTemp = `${backupPath}.tmp-${randomUUID()}`;
        try {
          await writeFile(backupTemp, current.rawBytes);
          await rename(backupTemp, backupPath);
        } catch (error) {
          await rm(backupTemp, { force: true }).catch(() => undefined);
          throw error;
        }
      }

      const tempPath = `${workspacePath}.tmp-${randomUUID()}`;
      try {
        await writeFile(tempPath, pending.nextJson, 'utf8');
        await rename(tempPath, workspacePath);
      } catch (error) {
        await rm(tempPath, { force: true }).catch(() => undefined);
        throw error;
      }

      if (pendingStore) {
        pendingStore.delete(input.confirmationToken);
        await this.writePendingStore(workspacePath, pendingStore);
      } else {
        this.pending.delete(input.confirmationToken);
      }

      let viewPath: string | null = null;
      const warnings: string[] = [];
      if (targetView) {
        const viewTemp = `${targetView}.tmp-${randomUUID()}`;
        try {
          await mkdir(dirname(targetView), { recursive: true });
          await writeFile(viewTemp, renderCabinetSummaryMarkdown(parsedNext, { updatedAt: parsedNext.exportedAt }), 'utf8');
          await rename(viewTemp, targetView);
          viewPath = targetView;
        } catch (error) {
          await rm(viewTemp, { force: true }).catch(() => undefined);
          warnings.push(
            `主数据 workspace.json 已成功保存，但更新只读汇总视图 ${targetView} 失败：${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      return {
        applied: true,
        workspacePath,
        backupPath,
        viewPath,
        warnings,
        previousSha256: pending.expectedSha256,
        newSha256: pending.nextSha256,
        profilesCount: pending.profilesCount,
        cabinetItemsCount: pending.cabinetItemsCount,
        disclaimer: MANDATORY_DISCLAIMER,
      };
    });
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, item] of this.pending.entries()) {
      if (item.expiresAtMs <= nowMs) this.pending.delete(key);
    }
  }

  private async readPendingStore(workspacePath: string, nowMs: number): Promise<Map<string, PendingPatch>> {
    const filePath = pendingFilePathFor(workspacePath);
    const store = new Map<string, PendingPatch>();
    let raw: string;
    try {
      raw = await readFile(filePath, 'utf8');
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return store;
      }
      throw new Error(`无法读取待确认令牌缓存 ${filePath}：${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (isValidPendingPatch(entry) && entry.expiresAtMs > nowMs) {
            store.set(entry.token, entry);
          }
        }
      }
    } catch {
      // Corrupted pending token cache is discarded safely; workspace.json is untouched.
    }
    return store;
  }

  private async writePendingStore(workspacePath: string, store: Map<string, PendingPatch>): Promise<void> {
    const filePath = pendingFilePathFor(workspacePath);
    if (store.size === 0) {
      await rm(filePath, { force: true }).catch(() => undefined);
      return;
    }
    await mkdir(dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.tmp-${randomUUID()}`;
    try {
      await writeFile(tempPath, JSON.stringify([...store.values()], null, 2), 'utf8');
      await rename(tempPath, filePath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
