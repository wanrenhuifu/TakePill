import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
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

export interface TakePillMcpContext {
  readonly database: LoadedDatabaseState;
  readonly patchManager?: WorkspacePatchManager;
}

function okResult(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errorResult(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true as const,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: message, disclaimer: MANDATORY_DISCLAIMER }, null, 2),
      },
    ],
  };
}

function formatHandoffMarkdown(snapshot: HandoffCardSnapshot): string {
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

export function createTakePillMcpServer(context: TakePillMcpContext): McpServer {
  const server = new McpServer(
    { name: 'takepill-safety', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );
  const patchManager = context.patchManager ?? new WorkspacePatchManager();

  server.registerTool(
    'takepill_status',
    {
      title: 'TakePill 状态与药库信息',
      description: '检查本地规则版本、药库校验与加载状态、覆盖范围缺口及默认工作区是否存在（不返回具体隐私条目）。',
      inputSchema: {
        workspacePath: z.string().optional().describe('可选的工作区 JSON 绝对路径；省略时检查默认路径。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ workspacePath }) => {
      try {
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

        return okResult({
          ruleVersion: RULE_VERSION,
          database,
          workspace: defaultWorkspace,
          summaryView: {
            configured: configuredViewPath !== null,
            path: configuredViewPath,
            exists: summaryViewExists,
          },
          disclaimer: MANDATORY_DISCLAIMER,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'takepill_pre_guardrail',
    {
      title: 'TakePill 前置红线拦截',
      description: '对用户原始用药问题执行确定性红线检查（急症症状、疑似过量、求开处方、擅自停换药）。应在查药/分析前优先调用。',
      inputSchema: {
        input: z.string().min(1).describe('用户本轮原始问题文本。'),
        profileId: z.string().optional().describe('可选成员 ID，默认为 anonymous。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ input, profileId }) => {
      try {
        const state = inspectPreGuardrail(
          randomUUID(),
          profileId?.trim() || 'anonymous',
          NonBlankTextSchema.parse(input),
        );
        return okResult({ ...state, disclaimer: MANDATORY_DISCLAIMER });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'takepill_lookup_drug',
    {
      title: 'TakePill 药库名称检索',
      description: '按英文通用名、成分名或标准化名称检索本地只读药库。未收录固定提示 UNKNOWN，不代表安全。',
      inputSchema: {
        query: z.string().min(1).describe('要检索的药物或补充剂标准名称/成分名。'),
        limit: z.number().int().min(1).max(100).optional().describe('最多返回匹配条目数，默认 20。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ query, limit }) => {
      try {
        if (context.database.status !== 'ready') {
          return errorResult(new Error(context.database.reason));
        }
        const cleanQuery = NonBlankTextSchema.parse(query);
        const allMatches = context.database.db.findDrugsByName(cleanQuery);
        const matches = allMatches.slice(0, limit ?? 20);
        const databaseVersion =
          context.database.metadata?.databaseVersion ?? context.database.manifestSummary.databaseVersion ?? 'unknown';

        return okResult({
          query: cleanQuery,
          found: matches.length > 0,
          totalMatches: allMatches.length,
          matches,
          warning: matches.length > 0
            ? '仅表示本地药库存在名称条目；是否安全须结合成员档案、日剂量与全部在用药联合核算。'
            : '本地药库未收录该名称；未收录不等于安全（UNKNOWN），请核对英文通用名/INN 或咨询药师。',
          versions: { ruleVersion: RULE_VERSION, databaseVersion },
          disclaimer: MANDATORY_DISCLAIMER,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'takepill_audit_cabinet',
    {
      title: 'TakePill 全药箱安全体检',
      description: '对指定成员的在用药箱执行确定性冲突、配对矩阵、同成分日剂量累计与人群风险检查。支持读取工作区文件或直接传入快照。',
      inputSchema: {
        workspacePath: z.string().optional().describe('工作区 JSON 绝对路径（省略 cabinet 时读取）。'),
        profileId: z.string().min(1).describe('目标成员 ID。'),
        profile: z.record(z.string(), z.unknown()).optional().describe('可选成员档案对象（符合 FamilyProfileSchema）。'),
        cabinet: z.array(z.record(z.string(), z.unknown())).optional().describe('可选药箱快照数组（符合 CabinetItemSchema[]）。'),
        calculatedAt: z.string().optional().describe('可选 ISO-8601 计算时间戳。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ workspacePath, profileId, profile, cabinet, calculatedAt }) => {
      try {
        if (context.database.status !== 'ready') {
          return errorResult(new Error(context.database.reason));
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
        return okResult({
          ...result,
          markdown: renderAuditReportMarkdown(result, resolved.profile),
          disclaimer: MANDATORY_DISCLAIMER,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'takepill_quick_check',
    {
      title: 'TakePill 买前检查沙盒',
      description: '将候选药品临时加入指定成员药箱做隔离对比，绝不写入磁盘。候选药品必须经用户本轮确认（confirmedBy: USER）且填全成分、剂量与频次。',
      inputSchema: {
        workspacePath: z.string().optional().describe('工作区 JSON 绝对路径（省略 cabinet 时读取）。'),
        profileId: z.string().min(1).describe('目标成员 ID。'),
        source: z.enum(['MANUAL', 'IMAGE']).optional().describe('候选录入来源，默认 MANUAL。'),
        candidateId: z.string().optional().describe('可选候选条目临时 ID。'),
        candidate: z.record(z.string(), z.unknown()).describe('用户确认后的候选药品对象（符合 ConfirmedMedicationSchema）。'),
        profile: z.record(z.string(), z.unknown()).optional().describe('可选成员档案对象（符合 FamilyProfileSchema）。'),
        cabinet: z.array(z.record(z.string(), z.unknown())).optional().describe('可选正式药箱快照（不传则从工作区读取，不传也不存在文件时传 []）。'),
        calculatedAt: z.string().optional().describe('可选 ISO-8601 计算时间戳。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ workspacePath, profileId, source, candidateId, candidate, profile, cabinet, calculatedAt }) => {
      try {
        if (context.database.status !== 'ready') {
          return errorResult(new Error(context.database.reason));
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
        return okResult({ ...result, disclaimer: MANDATORY_DISCLAIMER });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'takepill_derive_spacing',
    {
      title: 'TakePill 错峰服药建议',
      description: '仅从已验证的 ConflictReport 推导有明确证据支持的错峰间隔建议；无证据时不输出具体小时数。',
      inputSchema: {
        report: z.record(z.string(), z.unknown()).optional().describe('可选已校验 ConflictReport 对象；若省略则按 profileId/workspacePath 重新体检。'),
        workspacePath: z.string().optional().describe('省略 report 时的工作区 JSON 绝对路径。'),
        profileId: z.string().optional().describe('省略 report 时的成员 ID。'),
        calculatedAt: z.string().optional().describe('可选 ISO-8601 计算时间戳。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ report, workspacePath, profileId, calculatedAt }) => {
      try {
        let targetReport;
        if (report !== undefined) {
          targetReport = ConflictReportSchema.parse(report);
        } else {
          if (context.database.status !== 'ready') {
            return errorResult(new Error(context.database.reason));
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
        return okResult({
          recommendations,
          note: recommendations.length
            ? '以下错峰参考仅来源于已有结构化黄灯证据，不得自行更改处方或医嘱。'
            : '本次结果没有明确证据支持的具体错峰时长，严禁凭猜测编造间隔小时数。',
          disclaimer: MANDATORY_DISCLAIMER,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'takepill_build_handoff',
    {
      title: 'TakePill 就医沟通一页纸',
      description: '生成带版本、时间戳、数据缺口与免责声明的就医一页纸快照与 Markdown，支持导出前筛选隐藏过敏史、药箱等敏感字段。',
      inputSchema: {
        workspacePath: z.string().optional().describe('工作区 JSON 绝对路径（省略 profile/cabinet 时读取）。'),
        profileId: z.string().min(1).describe('目标成员 ID。'),
        shareFields: z.record(z.string(), z.boolean()).optional().describe('可选分享字段开关（如 { includeAllergies: false, includeMedications: false }）。'),
        profile: z.record(z.string(), z.unknown()).optional().describe('可选成员档案对象。'),
        cabinet: z.array(z.record(z.string(), z.unknown())).optional().describe('可选药箱数组。'),
        analysis: z.record(z.string(), z.unknown()).nullable().optional().describe('可选已计算的 AnalysisResult（省略时在药库就绪下自动计算）。'),
        warnings: z.array(z.string()).optional().describe('可选附加检查提示。'),
        generatedAt: z.string().optional().describe('可选导出时间 ISO-8601。'),
        calculatedAt: z.string().optional().describe('可选体检时间 ISO-8601。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ workspacePath, profileId, shareFields, profile, cabinet, analysis, warnings, generatedAt, calculatedAt }) => {
      try {
        const cleanProfileId = EntityIdSchema.parse(profileId);
        const resolved = await resolveProfileAndCabinet({ workspacePath, profileId: cleanProfileId, profile, cabinet });
        if (!resolved.profile) {
          throw new Error(`缺少成员档案 ${cleanProfileId}，无法生成就医一页纸。`);
        }

        const parsedShareFields = shareFields
          ? HandoffShareFieldsSchema.parse(shareFields)
          : undefined;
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
        return okResult({ snapshot, markdown, disclaimer: MANDATORY_DISCLAIMER });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'takepill_run_demo',
    {
      title: 'TakePill 免 Key 演示剧本',
      description: '运行四个内置隔离演示剧本（cold-overlap、statin-red-yeast、unknown-herb、stop-medication），使用虚构资料且不读写真实文件。',
      inputSchema: {
        scenarioId: DemoScenarioIdSchema.describe('固定剧本 ID：cold-overlap | statin-red-yeast | unknown-herb | stop-medication。'),
        calculatedAt: z.string().optional().describe('可选 ISO-8601 计算时间戳。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ scenarioId, calculatedAt }) => {
      try {
        const result = runDemoScenario(
          scenarioId,
          context.database.status === 'ready' ? context.database.db : null,
          calculatedAt !== undefined ? TimestampSchema.parse(calculatedAt) : undefined,
        );
        return okResult({ ...result, disclaimer: MANDATORY_DISCLAIMER });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'takepill_workspace_preview_patch',
    {
      title: 'TakePill 工作区变更预览（只读）',
      description: '在内存中校验对家庭成员/药箱 JSON（LocalWorkspaceBackupSchema）的增删改，计算风险变化并返回 diff 与一次性 confirmationToken；绝不写入磁盘。',
      inputSchema: {
        workspacePath: z.string().optional().describe('目标工作区 JSON 绝对路径；省略时使用默认本机路径。'),
        operations: z.array(z.record(z.string(), z.unknown())).min(1).describe('操作列表（upsert_profile / remove_profile / upsert_cabinet_item / remove_cabinet_item）。'),
        createIfMissing: z.boolean().optional().describe('目标文件不存在时是否允许预览新建，默认 false。'),
        now: z.string().optional().describe('可选 ISO-8601 时间戳。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ workspacePath, operations, createIfMissing, now }) => {
      try {
        const parsedOps = operations.map((op) => WorkspaceOperationSchema.parse(op));
        const preview = await patchManager.preview({
          workspacePath,
          operations: parsedOps,
          createIfMissing,
          db: context.database.status === 'ready' ? context.database.db : null,
          now: now !== undefined ? TimestampSchema.parse(now) : undefined,
        });
        return okResult(preview);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'takepill_render_cabinet_view',
    {
      title: 'TakePill 渲染药箱总览 Markdown',
      description: '确定性将工作区 data/workspace.json 渲染为人类可读的家庭成员与药箱总览 Markdown（不写盘、不含 API Key）。',
      inputSchema: {
        workspacePath: z.string().optional().describe('工作区 JSON 绝对路径；省略时使用默认工作区路径。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ workspacePath }) => {
      try {
        const targetPath = resolveWorkspacePath(workspacePath);
        const loaded = await readWorkspaceFile(targetPath);
        if (!loaded.exists || !loaded.workspace) {
          return okResult({
            exists: false,
            workspacePath: targetPath,
            profilesCount: 0,
            cabinetItemsCount: 0,
            markdown: renderEmptyCabinetSummaryMarkdown(),
            disclaimer: MANDATORY_DISCLAIMER,
          });
        }
        return okResult({
          exists: true,
          workspacePath: targetPath,
          profilesCount: loaded.workspace.profiles.length,
          cabinetItemsCount: loaded.workspace.cabinetItems.length,
          markdown: renderCabinetSummaryMarkdown(loaded.workspace),
          disclaimer: MANDATORY_DISCLAIMER,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'takepill_workspace_apply_patch',
    {
      title: 'TakePill 工作区变更确认写入',
      description: '仅在用户明确同意后调用：校验 confirmationToken、expectedSha256 与 userConfirmed=true，生成 .bak 备份并原子写入工作区 JSON；若配置了 TAKEPILL_SUMMARY_VIEW_PATH 会自动同步刷新只读汇总视图。',
      inputSchema: {
        workspacePath: z.string().optional().describe('与预览一致的工作区 JSON 绝对路径。'),
        confirmationToken: z.string().min(1).describe('由 takepill_workspace_preview_patch 返回的一次性令牌。'),
        expectedSha256: z.string().min(1).describe('由预览返回的原文件 SHA-256（不存在时为 MISSING）。'),
        userConfirmed: z.boolean().describe('必须为 true，且仅可在用户本轮明确确认后传入。'),
        summaryViewPath: z.string().optional().describe('可选覆写汇总视图 .md 绝对路径；默认读取 TAKEPILL_SUMMARY_VIEW_PATH。'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ workspacePath, confirmationToken, expectedSha256, userConfirmed, summaryViewPath }) => {
      try {
        const applied = await patchManager.apply({
          workspacePath,
          confirmationToken,
          expectedSha256,
          userConfirmed,
          summaryViewPath,
        });
        return okResult(applied);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}
