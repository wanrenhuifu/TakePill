import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access } from 'node:fs/promises';
import {
  analyzeCabinetAudit,
  analyzeQuickCheck,
  buildHandoffSnapshot,
  deriveSpacingRecommendations,
  exceedsAuditBudget,
  inspectPreGuardrail,
  MANDATORY_DISCLAIMER,
  RULE_VERSION,
  runDemoScenario,
} from '@takepill/core';
import {
  AnalysisResultSchema,
  CabinetItemSchema,
  ConfirmedMedicationSchema,
  ConflictReportSchema,
  DemoScenarioIdSchema,
  EntityIdSchema,
  FamilyProfileSchema,
  HandoffShareFieldsSchema,
  NonBlankTextSchema,
  TimestampSchema,
  type AnalysisResult,
  type CabinetItem,
  type FamilyProfile,
  type HandoffCardSnapshot,
} from '@takepill/shared';
import { z } from 'zod';
import type { LoadedDatabaseState } from './database.js';
import { resolveSummaryViewPath, resolveWorkspacePath } from './paths.js';
import { renderAuditReportMarkdown, renderCabinetSummaryMarkdown, renderEmptyCabinetSummaryMarkdown } from './views.js';
import { readWorkspaceFile, WorkspaceOperationSchema, WorkspacePatchManager } from './workspace.js';

export const TAKEPILL_TOOL_NAMES = [
  'takepill_status',
  'takepill_pre_guardrail',
  'takepill_lookup_drug',
  'takepill_audit_cabinet',
  'takepill_quick_check',
  'takepill_derive_spacing',
  'takepill_build_handoff',
  'takepill_render_cabinet_view',
  'takepill_run_demo',
  'takepill_workspace_preview_patch',
  'takepill_workspace_apply_patch',
] as const;

export type TakePillToolName = (typeof TAKEPILL_TOOL_NAMES)[number];

export interface TakePillToolContext {
  readonly database: LoadedDatabaseState;
  readonly patchManager: WorkspacePatchManager;
}

export function formatHandoffMarkdown(snapshot: HandoffCardSnapshot): string {
  const lines: string[] = [`# ${snapshot.title}`, ''];
  lines.push('## 成员档案');
  for (const field of snapshot.profileFields) {
    lines.push(`- **${field.label}**：${field.value}`);
  }
  if (snapshot.excludedFields.length) {
    lines.push(`- **已排除分享字段**：${snapshot.excludedFields.join('、')}`);
  }
  lines.push('');

  lines.push('## 在服药物与保健品');
  if (!snapshot.medications.length) {
    lines.push(snapshot.medicationsOmitted ? '- 已在导出前手动隐藏在服清单。' : '- 当前成员药箱还没有已确认条目。');
  } else {
    for (const med of snapshot.medications) {
      lines.push(`- **${med.name}**（${med.frequency}）`);
      for (const ing of med.ingredients) {
        lines.push(`  - ${ing}`);
      }
    }
  }
  lines.push('');

  lines.push('## 红黄风险与证据');
  if (snapshot.overallRisk) {
    lines.push(`- **总体风险**：${snapshot.overallRisk}`);
  }
  if (!snapshot.risks.length) {
    lines.push('- 本次检查未记录红/黄风险（不代表已排除全部风险，仍请药师核对完整清单与病史）。');
  } else {
    for (const risk of snapshot.risks) {
      lines.push(`- **[${risk.level}] ${risk.subject}**：${risk.reason}`);
      for (const ev of risk.evidenceLines) {
        lines.push(`  - ${ev}`);
      }
    }
  }
  lines.push('');

  if (snapshot.unknownGaps.length) {
    lines.push('## 未知项与数据缺口');
    for (const gap of snapshot.unknownGaps) {
      lines.push(`- **[${gap.level}] ${gap.subject}**：${gap.reason}`);
      for (const ev of gap.evidenceLines) {
        lines.push(`  - ${ev}`);
      }
    }
    lines.push('');
  }

  if (snapshot.warnings.length) {
    lines.push('## 检查提示');
    for (const warning of snapshot.warnings) {
      lines.push(`- ${warning}`);
    }
    lines.push('');
  }

  const versionText = snapshot.versions
    ? `规则 ${snapshot.versions.ruleVersion} · 药库 ${snapshot.versions.databaseVersion}`
    : '尚未运行本地体检';
  lines.push(`> 体检时间：${snapshot.calculatedAt ?? '—'} · 导出时间：${snapshot.generatedAt} · ${versionText}`);
  lines.push(`> ${snapshot.disclaimers.join(' ')}`);
  return lines.join('\n');
}

async function resolveProfileAndCabinet(options: {
  readonly workspacePath?: string | undefined;
  readonly profileId: string;
  readonly profile?: Record<string, unknown> | undefined;
  readonly cabinet?: readonly Record<string, unknown>[] | undefined;
}): Promise<{ readonly profile?: FamilyProfile; readonly cabinet: CabinetItem[] }> {
  if (options.cabinet !== undefined) {
    const profile = options.profile ? FamilyProfileSchema.parse(options.profile) : undefined;
    const cabinet = options.cabinet.map((item) => CabinetItemSchema.parse(item));
    return { ...(profile ? { profile } : {}), cabinet };
  }

  const targetPath = resolveWorkspacePath(options.workspacePath);
  const loaded = await readWorkspaceFile(targetPath);
  if (!loaded.exists || !loaded.workspace) {
    throw new Error(`工作区文件不存在：${targetPath}。请先创建成员档案与药箱，或在调用时传入 profile 与 cabinet。`);
  }
  const foundProfile = loaded.workspace.profiles.find((p) => p.id === options.profileId);
  if (!foundProfile) {
    throw new Error(`在工作区 ${targetPath} 中未找到成员档案：${options.profileId}`);
  }
  const profile = options.profile ? FamilyProfileSchema.parse(options.profile) : foundProfile;
  const cabinet = loaded.workspace.cabinetItems.filter(
    (item) => item.profileId === options.profileId && item.status !== 'STOPPED',
  );
  return { profile, cabinet };
}

const StatusArgsSchema = z.object({
  workspacePath: z.string().optional(),
});

const PreGuardrailArgsSchema = z.object({
  input: z.string().min(1),
  profileId: z.string().optional(),
});

const LookupDrugArgsSchema = z.object({
  query: z.string().min(1),
  limit: z.number().int().min(1).max(100).optional(),
});

const AuditCabinetArgsSchema = z.object({
  workspacePath: z.string().optional(),
  profileId: z.string().min(1),
  profile: z.record(z.string(), z.unknown()).optional(),
  cabinet: z.array(z.record(z.string(), z.unknown())).optional(),
  calculatedAt: z.string().optional(),
});

const QuickCheckArgsSchema = z.object({
  workspacePath: z.string().optional(),
  profileId: z.string().min(1),
  source: z.enum(['MANUAL', 'IMAGE']).optional(),
  candidateId: z.string().optional(),
  candidate: z.record(z.string(), z.unknown()),
  profile: z.record(z.string(), z.unknown()).optional(),
  cabinet: z.array(z.record(z.string(), z.unknown())).optional(),
  calculatedAt: z.string().optional(),
});

const DeriveSpacingArgsSchema = z.object({
  report: z.record(z.string(), z.unknown()).optional(),
  workspacePath: z.string().optional(),
  profileId: z.string().optional(),
  calculatedAt: z.string().optional(),
});

const BuildHandoffArgsSchema = z.object({
  workspacePath: z.string().optional(),
  profileId: z.string().min(1),
  shareFields: z.record(z.string(), z.boolean()).optional(),
  profile: z.record(z.string(), z.unknown()).optional(),
  cabinet: z.array(z.record(z.string(), z.unknown())).optional(),
  analysis: z.record(z.string(), z.unknown()).nullable().optional(),
  warnings: z.array(z.string()).optional(),
  generatedAt: z.string().optional(),
  calculatedAt: z.string().optional(),
});

const RenderCabinetViewArgsSchema = z.object({
  workspacePath: z.string().optional(),
});

const RunDemoArgsSchema = z.object({
  scenarioId: DemoScenarioIdSchema,
  calculatedAt: z.string().optional(),
});

const PreviewPatchArgsSchema = z.object({
  workspacePath: z.string().optional(),
  operations: z.array(z.record(z.string(), z.unknown())).min(1),
  createIfMissing: z.boolean().optional(),
  now: z.string().optional(),
});

const ApplyPatchArgsSchema = z.object({
  workspacePath: z.string().optional(),
  confirmationToken: z.string().min(1),
  expectedSha256: z.string().min(1),
  userConfirmed: z.boolean(),
  summaryViewPath: z.string().optional(),
});

export async function executeTakePillTool(
  name: string,
  rawArgs: unknown,
  context: TakePillToolContext,
): Promise<unknown> {
  const argsObj = rawArgs === undefined || rawArgs === null ? {} : rawArgs;

  switch (name) {
    case 'takepill_status': {
      const { workspacePath } = StatusArgsSchema.parse(argsObj);
      const targetWorkspace = resolveWorkspacePath(workspacePath);
      let defaultWorkspace: Record<string, unknown>;
      try {
        const read = await readWorkspaceFile(targetWorkspace);
        defaultWorkspace = read.exists && read.workspace
          ? {
              path: targetWorkspace,
              exists: true,
              valid: true,
              sha256: read.sha256,
              profilesCount: read.workspace.profiles.length,
              cabinetItemsCount: read.workspace.cabinetItems.length,
            }
          : { path: targetWorkspace, exists: false, valid: true };
      } catch (error) {
        defaultWorkspace = {
          path: targetWorkspace,
          exists: true,
          valid: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }

      const database = context.database.status === 'ready'
        ? {
            status: 'ready',
            dbPath: context.database.dbPath,
            manifestPath: context.database.manifestPath,
            metadata: context.database.metadata,
            manifestSummary: context.database.manifestSummary,
          }
        : {
            status: 'unavailable',
            reason: context.database.reason,
            checkedPaths: context.database.checkedPaths,
            manifestPath: context.database.manifestPath,
          };

      const configuredViewPath = resolveSummaryViewPath();
      let summaryViewExists = false;
      if (configuredViewPath) {
        try {
          await access(configuredViewPath, fsConstants.R_OK);
          summaryViewExists = true;
        } catch {
          summaryViewExists = false;
        }
      }

      return {
        ruleVersion: RULE_VERSION,
        database,
        workspace: defaultWorkspace,
        summaryView: {
          configured: configuredViewPath !== null,
          path: configuredViewPath,
          exists: summaryViewExists,
        },
        disclaimer: MANDATORY_DISCLAIMER,
      };
    }

    case 'takepill_pre_guardrail': {
      const { input, profileId } = PreGuardrailArgsSchema.parse(argsObj);
      const state = inspectPreGuardrail(
        randomUUID(),
        profileId?.trim() || 'anonymous',
        NonBlankTextSchema.parse(input),
      );
      return { ...state, disclaimer: MANDATORY_DISCLAIMER };
    }

    case 'takepill_lookup_drug': {
      const { query, limit } = LookupDrugArgsSchema.parse(argsObj);
      if (context.database.status !== 'ready') {
        throw new Error(context.database.reason);
      }
      const cleanQuery = NonBlankTextSchema.parse(query);
      const allMatches = context.database.db.findDrugsByName(cleanQuery);
      const matches = allMatches.slice(0, limit ?? 20);
      const databaseVersion =
        context.database.metadata?.databaseVersion ?? context.database.manifestSummary.databaseVersion ?? 'unknown';

      return {
        query: cleanQuery,
        found: matches.length > 0,
        totalMatches: allMatches.length,
        matches,
        warning: matches.length > 0
          ? '仅表示本地药库存在名称条目；是否安全须结合成员档案、日剂量与全部在用药联合核算。'
          : '本地药库未收录该名称；未收录不等于安全（UNKNOWN），请核对英文通用名/INN 或咨询药师。',
        versions: { ruleVersion: RULE_VERSION, databaseVersion },
        disclaimer: MANDATORY_DISCLAIMER,
      };
    }

    case 'takepill_audit_cabinet': {
      const { workspacePath, profileId, profile, cabinet, calculatedAt } = AuditCabinetArgsSchema.parse(argsObj);
      if (context.database.status !== 'ready') {
        throw new Error(context.database.reason);
      }
      const cleanProfileId = EntityIdSchema.parse(profileId);
      const resolved = await resolveProfileAndCabinet({ workspacePath, profileId: cleanProfileId, profile, cabinet });
      const activeCabinet = resolved.cabinet.filter((item) => item.status !== 'STOPPED');
      if (exceedsAuditBudget(activeCabinet)) {
        throw new Error('药箱超过单次核对上限（50 条在用药品或 100 项成分），无法生成完整体检报告，请携带清单咨询药师。');
      }
      const parsedCalculatedAt = calculatedAt !== undefined ? TimestampSchema.parse(calculatedAt) : undefined;
      const result = analyzeCabinetAudit(
        {
          profileId: cleanProfileId,
          ...(resolved.profile ? { profile: resolved.profile } : {}),
          cabinet: activeCabinet,
          ...(parsedCalculatedAt ? { calculatedAt: parsedCalculatedAt } : {}),
        },
        context.database.db,
      );
      return {
        ...result,
        markdown: renderAuditReportMarkdown(result, resolved.profile),
        disclaimer: MANDATORY_DISCLAIMER,
      };
    }

    case 'takepill_quick_check': {
      const { workspacePath, profileId, source, candidateId, candidate, profile, cabinet, calculatedAt } =
        QuickCheckArgsSchema.parse(argsObj);
      if (context.database.status !== 'ready') {
        throw new Error(context.database.reason);
      }
      const cleanProfileId = EntityIdSchema.parse(profileId);
      const confirmedCandidate = ConfirmedMedicationSchema.parse(candidate);
      const resolved = await resolveProfileAndCabinet({ workspacePath, profileId: cleanProfileId, profile, cabinet });
      const activeCabinet = resolved.cabinet.filter((item) => item.status !== 'STOPPED');
      if (exceedsAuditBudget([...activeCabinet, {
        ...confirmedCandidate,
        id: candidateId ?? 'candidate-budget-probe',
        profileId: cleanProfileId,
      }])) {
        throw new Error('加上候选药品后超过单次核对上限（50 条药品或 100 项成分），无法生成买前完整报告。');
      }
      const parsedCalculatedAt = calculatedAt !== undefined ? TimestampSchema.parse(calculatedAt) : undefined;
      const result = analyzeQuickCheck(
        {
          profileId: cleanProfileId,
          source: source ?? 'MANUAL',
          ...(candidateId ? { candidateId: EntityIdSchema.parse(candidateId) } : {}),
          ...(resolved.profile ? { profile: resolved.profile } : {}),
          ...(parsedCalculatedAt ? { calculatedAt: parsedCalculatedAt } : {}),
        },
        confirmedCandidate,
        activeCabinet,
        context.database.db,
      );
      return { ...result, disclaimer: MANDATORY_DISCLAIMER };
    }

    case 'takepill_derive_spacing': {
      const { report, workspacePath, profileId, calculatedAt } = DeriveSpacingArgsSchema.parse(argsObj);
      let targetReport;
      if (report !== undefined) {
        targetReport = ConflictReportSchema.parse(report);
      } else {
        if (context.database.status !== 'ready') {
          throw new Error(context.database.reason);
        }
        if (!profileId?.trim()) {
          throw new Error('请提供 report，或提供 profileId 以基于药箱生成报告。');
        }
        const cleanProfileId = EntityIdSchema.parse(profileId);
        const resolved = await resolveProfileAndCabinet({ workspacePath, profileId: cleanProfileId });
        const activeCabinet = resolved.cabinet.filter((item) => item.status !== 'STOPPED');
        if (exceedsAuditBudget(activeCabinet)) {
          throw new Error('药箱超过单次核对上限，无法生成错峰建议。');
        }
        const audit = analyzeCabinetAudit(
          {
            profileId: cleanProfileId,
            ...(resolved.profile ? { profile: resolved.profile } : {}),
            cabinet: activeCabinet,
            ...(calculatedAt ? { calculatedAt: TimestampSchema.parse(calculatedAt) } : {}),
          },
          context.database.db,
        );
        targetReport = audit.report;
      }
      const recommendations = deriveSpacingRecommendations(targetReport);
      return {
        recommendations,
        note: recommendations.length
          ? '以下错峰参考仅来源于已有结构化黄灯证据，不得自行更改处方或医嘱。'
          : '本次结果没有明确证据支持的具体错峰时长，严禁凭猜测编造间隔小时数。',
        disclaimer: MANDATORY_DISCLAIMER,
      };
    }

    case 'takepill_build_handoff': {
      const { workspacePath, profileId, shareFields, profile, cabinet, analysis, warnings, generatedAt, calculatedAt } =
        BuildHandoffArgsSchema.parse(argsObj);
      const cleanProfileId = EntityIdSchema.parse(profileId);
      const resolved = await resolveProfileAndCabinet({ workspacePath, profileId: cleanProfileId, profile, cabinet });
      if (!resolved.profile) {
        throw new Error(`缺少成员档案 ${cleanProfileId}，无法生成就医一页纸。`);
      }

      const parsedShareFields = shareFields ? HandoffShareFieldsSchema.parse(shareFields) : undefined;
      let resolvedAnalysis: AnalysisResult | null = null;
      const extraWarnings: string[] = [...(warnings ?? [])];

      if (analysis !== undefined) {
        resolvedAnalysis = analysis === null ? null : AnalysisResultSchema.parse(analysis);
      } else if (context.database.status === 'ready') {
        const activeCabinet = resolved.cabinet.filter((item) => item.status !== 'STOPPED');
        if (exceedsAuditBudget(activeCabinet)) {
          extraWarnings.push('药箱超出单次核对上限，未附带自动冲突报告。');
        } else if (activeCabinet.length > 0) {
          const audit = analyzeCabinetAudit(
            {
              profileId: cleanProfileId,
              profile: resolved.profile,
              cabinet: activeCabinet,
              ...(calculatedAt ? { calculatedAt: TimestampSchema.parse(calculatedAt) } : {}),
            },
            context.database.db,
          );
          resolvedAnalysis = { report: audit.report, evidence: audit.evidence };
          extraWarnings.push(...audit.warnings);
        }
      } else {
        extraWarnings.push('本地药库未就绪，本次就医一页纸未包含冲突体检结果。');
      }

      const snapshot = buildHandoffSnapshot({
        profile: resolved.profile,
        cabinet: resolved.cabinet,
        analysis: resolvedAnalysis,
        warnings: extraWarnings,
        ...(parsedShareFields ? { shareFields: parsedShareFields } : {}),
        ...(generatedAt ? { generatedAt: TimestampSchema.parse(generatedAt) } : {}),
      });
      const markdown = formatHandoffMarkdown(snapshot);
      return { snapshot, markdown, disclaimer: MANDATORY_DISCLAIMER };
    }

    case 'takepill_render_cabinet_view': {
      const { workspacePath } = RenderCabinetViewArgsSchema.parse(argsObj);
      const targetPath = resolveWorkspacePath(workspacePath);
      const loaded = await readWorkspaceFile(targetPath);
      if (!loaded.exists || !loaded.workspace) {
        return {
          exists: false,
          workspacePath: targetPath,
          profilesCount: 0,
          cabinetItemsCount: 0,
          markdown: renderEmptyCabinetSummaryMarkdown(),
          disclaimer: MANDATORY_DISCLAIMER,
        };
      }
      return {
        exists: true,
        workspacePath: targetPath,
        profilesCount: loaded.workspace.profiles.length,
        cabinetItemsCount: loaded.workspace.cabinetItems.length,
        markdown: renderCabinetSummaryMarkdown(loaded.workspace),
        disclaimer: MANDATORY_DISCLAIMER,
      };
    }

    case 'takepill_run_demo': {
      const { scenarioId, calculatedAt } = RunDemoArgsSchema.parse(argsObj);
      const result = runDemoScenario(
        scenarioId,
        context.database.status === 'ready' ? context.database.db : null,
        calculatedAt !== undefined ? TimestampSchema.parse(calculatedAt) : undefined,
      );
      return { ...result, disclaimer: MANDATORY_DISCLAIMER };
    }

    case 'takepill_workspace_preview_patch': {
      const { workspacePath, operations, createIfMissing, now } = PreviewPatchArgsSchema.parse(argsObj);
      const parsedOps = operations.map((op) => WorkspaceOperationSchema.parse(op));
      return context.patchManager.preview({
        workspacePath,
        operations: parsedOps,
        createIfMissing,
        db: context.database.status === 'ready' ? context.database.db : null,
        now: now !== undefined ? TimestampSchema.parse(now) : undefined,
      });
    }

    case 'takepill_workspace_apply_patch': {
      const { workspacePath, confirmationToken, expectedSha256, userConfirmed, summaryViewPath } =
        ApplyPatchArgsSchema.parse(argsObj);
      return context.patchManager.apply({
        workspacePath,
        confirmationToken,
        expectedSha256,
        userConfirmed,
        summaryViewPath,
      });
    }

    default:
      throw new Error(`未知工具名：${name}。支持的工具：${TAKEPILL_TOOL_NAMES.join(', ')}`);
  }
}
