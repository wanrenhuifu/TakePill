import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MANDATORY_DISCLAIMER } from '@takepill/core';
import { DemoScenarioIdSchema } from '@takepill/shared';
import { z } from 'zod';
import type { LoadedDatabaseState } from './database.js';
import { executeTakePillTool } from './tools.js';
import { WorkspacePatchManager } from './workspace.js';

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

export function createTakePillMcpServer(context: TakePillMcpContext): McpServer {
  const server = new McpServer(
    { name: 'takepill-safety', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );
  const patchManager = context.patchManager ?? new WorkspacePatchManager({
    persistPendingFile: process.env.TAKEPILL_PENDING_STORE === 'file',
  });
  const toolContext = { database: context.database, patchManager };

  const invoke = async (name: string, args: Record<string, unknown>) => {
    try {
      return okResult(await executeTakePillTool(name, args, toolContext));
    } catch (error) {
      return errorResult(error);
    }
  };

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
    (args) => invoke('takepill_status', args),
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
    (args) => invoke('takepill_pre_guardrail', args),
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
    (args) => invoke('takepill_lookup_drug', args),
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
    (args) => invoke('takepill_audit_cabinet', args),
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
    (args) => invoke('takepill_quick_check', args),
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
    (args) => invoke('takepill_derive_spacing', args),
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
    (args) => invoke('takepill_build_handoff', args),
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
    (args) => invoke('takepill_run_demo', args),
  );

  server.registerTool(
    'takepill_workspace_preview_patch',
    {
      title: 'TakePill 工作区变更预览（只读）',
      description: '在内存中校验对家庭成员/药箱 JSON（LocalWorkspaceBackupSchema）的增删改，计算风险变化并返回 diff 与一次性 confirmationToken；绝不写入主数据。',
      inputSchema: {
        workspacePath: z.string().optional().describe('目标工作区 JSON 绝对路径；省略时使用默认本机路径。'),
        summaryViewPath: z.string().nullable().optional().describe('可选覆写汇总视图 .md 绝对路径（传 null 禁用同步）；默认读取 TAKEPILL_SUMMARY_VIEW_PATH 或工坊总览。'),
        operations: z.array(z.record(z.string(), z.unknown())).min(1).describe('操作列表（upsert_profile / remove_profile / upsert_cabinet_item / remove_cabinet_item）。'),
        createIfMissing: z.boolean().optional().describe('目标文件不存在时是否允许预览新建，默认 false。'),
        now: z.string().optional().describe('可选 ISO-8601 时间戳。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) => invoke('takepill_workspace_preview_patch', args),
  );

  server.registerTool(
    'takepill_render_cabinet_view',
    {
      title: 'TakePill 渲染药箱总览 Markdown',
      description: '确定性将工作区 workspace.json 渲染为人类可读的家庭成员与药箱总览 Markdown（不写盘、不含 API Key）。',
      inputSchema: {
        workspacePath: z.string().optional().describe('工作区 JSON 绝对路径；省略时使用默认工作区路径。'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) => invoke('takepill_render_cabinet_view', args),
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
        summaryViewPath: z.string().nullable().optional().describe('可选校验汇总视图 .md 绝对路径（须与预览一致）；省略时使用预览锁定的目标。'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    (args) => invoke('takepill_workspace_apply_patch', args),
  );

  return server;
}
