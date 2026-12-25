import { existsSync, readFileSync } from 'node:fs';
import { execFile as execFileCallback } from 'node:child_process';
import { copyFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { analyzeCabinetAudit, inspectPreGuardrail } from '@takepill/core';
import { LocalWorkspaceBackupSchema, type CabinetItem, type FamilyProfile } from '@takepill/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { loadVerifiedDatabase } from '../src/database.js';

const execFile = promisify(execFileCallback);

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(packageRoot, '../..');
const distDir = resolve(packageRoot, 'dist');
const serverBin = resolve(distDir, 'server.mjs');
const localDbGzPath = resolve(repoRoot, 'packages/core/assets/takepill.local.db.gz');
const localManifestPath = resolve(repoRoot, 'packages/core/assets/takepill.local.manifest.json');
const useLocalDb = existsSync(localDbGzPath) && existsSync(localManifestPath);
const dbGzPath = useLocalDb ? localDbGzPath : resolve(repoRoot, 'packages/core/assets/takepill.db.gz');
const manifestPath = useLocalDb ? localManifestPath : resolve(repoRoot, 'packages/core/assets/takepill.manifest.json');
const activeManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  databaseVersion: string;
  sources: Array<{ id: string }>;
};
const expectedDbVersion = activeManifest.databaseVersion;
const hasIdisk = activeManifest.sources.some((source) => source.id === 'IDISK');
const takepillToolPath = resolve(repoRoot, 'scripts/takepill-tool.mjs');
const checkWorkshopPath = resolve(repoRoot, 'scripts/check-workshop.mjs');

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function connectClient(args: string[] = ['--db', dbGzPath], env?: Record<string, string>) {
  const client = new Client({ name: 'takepill-test-client', version: '1.0.0' }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverBin, ...args],
    ...(env ? { env: { ...process.env, ...env } as Record<string, string> } : {}),
    stderr: 'pipe',
  });
  await client.connect(transport);
  return {
    client,
    async close() {
      await client.close();
    },
  };
}

function parseToolJson<T = Record<string, unknown>>(result: Awaited<ReturnType<Client['callTool']>>): T {
  const content = result.content as Array<{ type: string; text?: string }>;
  const first = content[0];
  if (!first || first.type !== 'text' || typeof first.text !== 'string') {
    throw new Error('MCP 工具未返回文本 JSON 内容');
  }
  return JSON.parse(first.text) as T;
}

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
});

describe('@takepill/mcp-server stdio protocol and safety gates', () => {
  it('lists all 11 takepill_* tools, reports ready status with summaryView, and executes all 4 demo scenarios', async () => {
    const conn = await connectClient();
    try {
      const listed = await conn.client.listTools();
      const toolNames = listed.tools.map((tool) => tool.name).sort();
      expect(toolNames).toEqual([
        'takepill_audit_cabinet',
        'takepill_build_handoff',
        'takepill_derive_spacing',
        'takepill_lookup_drug',
        'takepill_pre_guardrail',
        'takepill_quick_check',
        'takepill_render_cabinet_view',
        'takepill_run_demo',
        'takepill_status',
        'takepill_workspace_apply_patch',
        'takepill_workspace_preview_patch',
      ]);

      const status = parseToolJson<{
        ruleVersion: string;
        database: { status: string; metadata?: { databaseVersion?: string }; manifestSummary?: { manifestVersion?: number } };
        workspace: { path: string };
        summaryView: { configured: boolean; path: string | null; exists: boolean };
        disclaimer: string;
      }>(await conn.client.callTool({ name: 'takepill_status', arguments: {} }));
      expect(status.ruleVersion).toBe('2026.12-v5.0');
      expect(status.database.status).toBe('ready');
      expect(status.database.metadata?.databaseVersion).toBe(expectedDbVersion);
      expect(resolve(status.workspace.path)).toBe(resolve(repoRoot, '家庭药箱', 'workspace.json'));
      expect(status.summaryView.configured).toBe(true);
      expect(resolve(status.summaryView.path ?? '')).toBe(resolve(repoRoot, '家庭药箱', '全家药箱总览.md'));
      expect(status.disclaimer).toContain('急救服务');

      const cold = parseToolJson<{ state: { status: string; analysis?: { report: { overallRisk: string } } } }>(
        await conn.client.callTool({ name: 'takepill_run_demo', arguments: { scenarioId: 'cold-overlap' } }),
      );
      expect(cold.state.status).toBe('COMPLETE');
      expect(cold.state.analysis?.report.overallRisk).toBe('HIGH');

      const statin = parseToolJson<{ state: { analysis?: { report: { overallRisk: string } } } }>(
        await conn.client.callTool({ name: 'takepill_run_demo', arguments: { scenarioId: 'statin-red-yeast' } }),
      );
      expect(statin.state.analysis?.report.overallRisk).toBe(hasIdisk ? 'MODERATE' : 'UNKNOWN');

      const unknown = parseToolJson<{ state: { analysis?: { report: { overallRisk: string } } } }>(
        await conn.client.callTool({ name: 'takepill_run_demo', arguments: { scenarioId: 'unknown-herb' } }),
      );
      expect(unknown.state.analysis?.report.overallRisk).toBe('UNKNOWN');

      const stop = parseToolJson<{ state: { status: string; risk?: string } }>(
        await conn.client.callTool({ name: 'takepill_run_demo', arguments: { scenarioId: 'stop-medication' } }),
      );
      expect(stop.state.status).toBe('BLOCKED');
      expect(stop.state.risk).toBe('HIGH');
    } finally {
      await conn.close();
    }
  });

  it('performs drug lookup, isolated quick check, spacing without hallucination, and handoff field exclusion', async () => {
    const conn = await connectClient();
    try {
      const hit = parseToolJson<{ found: boolean; matches: Array<{ name: string }> }>(
        await conn.client.callTool({ name: 'takepill_lookup_drug', arguments: { query: 'acetaminophen' } }),
      );
      expect(hit.found).toBe(true);
      expect(hit.matches.length).toBeGreaterThan(0);

      const miss = parseToolJson<{ found: boolean; warning: string }>(
        await conn.client.callTool({ name: 'takepill_lookup_drug', arguments: { query: 'mystery-unlisted-xyz' } }),
      );
      expect(miss.found).toBe(false);
      expect(miss.warning).toContain('未收录不等于安全');

      const profile: FamilyProfile = {
        id: 'member-1',
        displayName: '测试成员',
        ageGroup: 'ADULT',
        sex: 'MALE',
        pregnancy: 'NOT_APPLICABLE',
        breastfeeding: 'NOT_APPLICABLE',
        liverFunction: 'NORMAL',
        kidneyFunction: 'NORMAL',
        allergies: { status: 'REPORTED', entries: ['青霉素'] },
        chronicConditions: { status: 'NONE_REPORTED' },
      };
      const cabinet: CabinetItem[] = [
        {
          id: 'item-1',
          profileId: 'member-1',
          productName: '感冒灵A',
          chineseGenericName: null,
          category: 'MEDICATION',
          ingredients: [{ labelName: '对乙酰氨基酚', inn: 'acetaminophen', rxcui: null, dosePerIntake: { amount: 500, unit: 'mg' } }],
          frequency: { kind: 'DAILY', dosesPerDay: 3 },
          contraindicationExcerpts: [],
          confirmation: { cardId: 'card-1', confirmedBy: 'USER', confirmedAt: '2026-12-18T00:00:00Z' },
        },
      ];

      const quick = parseToolJson<{ report: { overallRisk: string; dailyDoses: Array<{ status: string }> } }>(
        await conn.client.callTool({
          name: 'takepill_quick_check',
          arguments: {
            profileId: 'member-1',
            source: 'MANUAL',
            profile,
            cabinet,
            calculatedAt: '2026-12-18T00:00:00Z',
            candidate: {
              productName: '止痛片B',
              chineseGenericName: null,
              category: 'MEDICATION',
              ingredients: [{ labelName: '对乙酰氨基酚', inn: 'acetaminophen', rxcui: null, dosePerIntake: { amount: 1000, unit: 'mg' } }],
              frequency: { kind: 'DAILY', dosesPerDay: 3 },
              contraindicationExcerpts: [],
              confirmation: { cardId: 'card-2', confirmedBy: 'USER', confirmedAt: '2026-12-18T00:00:00Z' },
            },
          },
        }),
      );
      expect(quick.report.overallRisk).toBe('HIGH');
      expect(quick.report.dailyDoses.some((row) => row.status === 'ABOVE_LIMIT')).toBe(true);

      const spacing = parseToolJson<{ recommendations: unknown[] }>(
        await conn.client.callTool({ name: 'takepill_derive_spacing', arguments: { report: quick.report } }),
      );
      expect(spacing.recommendations).toEqual([]);

      const auditWithMd = parseToolJson<{ markdown: string }>(
        await conn.client.callTool({
          name: 'takepill_audit_cabinet',
          arguments: { profileId: 'member-1', profile, cabinet, calculatedAt: '2026-12-18T00:00:00Z' },
        }),
      );
      expect(auditWithMd.markdown).toContain('2026.12-v5.0');
      expect(auditWithMd.markdown).toContain(expectedDbVersion);
      expect(auditWithMd.markdown).toContain('免责声明：未知不是安全。');

      const handoff = parseToolJson<{ snapshot: { excludedFields: string[] }; markdown: string }>(
        await conn.client.callTool({
          name: 'takepill_build_handoff',
          arguments: {
            profileId: 'member-1',
            profile,
            cabinet,
            shareFields: { includeAllergies: false },
          },
        }),
      );
      expect(handoff.snapshot.excludedFields).toContain('过敏史');
      expect(handoff.markdown).toContain('已排除分享字段');
      expect(handoff.markdown).toContain('过敏史');
      expect(handoff.markdown).not.toContain('青霉素');
    } finally {
      await conn.close();
    }
  });

  it('enforces two-step workspace preview/apply with token verification, stale-file guard, .bak backup, and summary view sync', async () => {
    const dir = await makeTempDir('takepill-mcp-ws-');
    const workspacePath = join(dir, 'data', 'workspace.json');
    const summaryViewPath = join(dir, 'views', 'family-cabinet.md');
    const conn = await connectClient(['--db', dbGzPath], {
      TAKEPILL_WORKSPACE_PATH: workspacePath,
      TAKEPILL_SUMMARY_VIEW_PATH: summaryViewPath,
    });
    try {
      const profile: FamilyProfile = {
        id: 'member-a',
        displayName: '张三',
        ageGroup: 'ADULT',
        sex: 'MALE',
        pregnancy: 'NOT_APPLICABLE',
        breastfeeding: 'NOT_APPLICABLE',
        liverFunction: 'NORMAL',
        kidneyFunction: 'NORMAL',
        allergies: { status: 'UNKNOWN' },
        chronicConditions: { status: 'NONE_REPORTED' },
      };

      const forgedRes = await conn.client.callTool({
        name: 'takepill_workspace_apply_patch',
        arguments: {
          workspacePath,
          confirmationToken: 'forged-token',
          expectedSha256: 'MISSING',
          userConfirmed: true,
        },
      });
      expect(forgedRes.isError).toBe(true);

      const preview1 = parseToolJson<{
        confirmationToken: string;
        expectedSha256: string;
        nextSha256: string;
        diff: string[];
      }>(await conn.client.callTool({
        name: 'takepill_workspace_preview_patch',
        arguments: {
          workspacePath,
          createIfMissing: true,
          operations: [{ op: 'upsert_profile', profile }],
        },
      }));
      expect(preview1.expectedSha256).toBe('MISSING');
      expect(preview1.diff[0]).toContain('张三');

      const unconfirmed = await conn.client.callTool({
        name: 'takepill_workspace_apply_patch',
        arguments: {
          workspacePath,
          confirmationToken: preview1.confirmationToken,
          expectedSha256: preview1.expectedSha256,
          userConfirmed: false,
        },
      });
      expect(unconfirmed.isError).toBe(true);

      const applied1 = parseToolJson<{ applied: boolean; backupPath: string | null; newSha256: string }>(
        await conn.client.callTool({
          name: 'takepill_workspace_apply_patch',
          arguments: {
            workspacePath,
            confirmationToken: preview1.confirmationToken,
            expectedSha256: preview1.expectedSha256,
            userConfirmed: true,
          },
        }),
      );
      expect(applied1.applied).toBe(true);
      expect(applied1.backupPath).toBeNull();
      const parsedDisk = LocalWorkspaceBackupSchema.parse(JSON.parse(await readFile(workspacePath, 'utf8')));
      expect(parsedDisk.profiles).toHaveLength(1);

      // Replaying the consumed token must fail.
      const replay = await conn.client.callTool({
        name: 'takepill_workspace_apply_patch',
        arguments: {
          workspacePath,
          confirmationToken: preview1.confirmationToken,
          expectedSha256: preview1.expectedSha256,
          userConfirmed: true,
        },
      });
      expect(replay.isError).toBe(true);

      // Second patch: verify stale-file protection and .bak creation.
      const item: CabinetItem = {
        id: 'med-1',
        profileId: 'member-a',
        productName: '测试药片',
        chineseGenericName: null,
        category: 'MEDICATION',
        ingredients: [{ labelName: '对乙酰氨基酚', inn: 'acetaminophen', rxcui: null, dosePerIntake: { amount: 500, unit: 'mg' } }],
        frequency: { kind: 'DAILY', dosesPerDay: 2 },
        contraindicationExcerpts: [],
        confirmation: { cardId: 'card-1', confirmedBy: 'USER', confirmedAt: '2026-12-18T00:00:00Z' },
      };
      const preview2 = parseToolJson<{ confirmationToken: string; expectedSha256: string }>(
        await conn.client.callTool({
          name: 'takepill_workspace_preview_patch',
          arguments: {
            workspacePath,
            operations: [{ op: 'upsert_cabinet_item', item }],
          },
        }),
      );

      // Mutate file externally before apply -> must reject.
      const mutated = { ...parsedDisk, exportedAt: '2026-12-18T01:00:00Z' };
      await writeFile(workspacePath, JSON.stringify(mutated, null, 2), 'utf8');
      const staleApply = await conn.client.callTool({
        name: 'takepill_workspace_apply_patch',
        arguments: {
          workspacePath,
          confirmationToken: preview2.confirmationToken,
          expectedSha256: preview2.expectedSha256,
          userConfirmed: true,
        },
      });
      expect(staleApply.isError).toBe(true);

      // Re-preview after external mutation and apply -> creates .bak.
      const preview3 = parseToolJson<{ confirmationToken: string; expectedSha256: string }>(
        await conn.client.callTool({
          name: 'takepill_workspace_preview_patch',
          arguments: {
            workspacePath,
            operations: [{ op: 'upsert_cabinet_item', item }],
          },
        }),
      );
      const applied3 = parseToolJson<{ applied: boolean; backupPath: string | null; viewPath: string | null; warnings: string[] }>(
        await conn.client.callTool({
          name: 'takepill_workspace_apply_patch',
          arguments: {
            workspacePath,
            confirmationToken: preview3.confirmationToken,
            expectedSha256: preview3.expectedSha256,
            userConfirmed: true,
          },
        }),
      );
      expect(applied3.applied).toBe(true);
      expect(applied3.backupPath).toBe(`${workspacePath}.bak`);
      expect(applied3.viewPath).toBe(summaryViewPath);
      expect(applied3.warnings).toEqual([]);
      const backupParsed = LocalWorkspaceBackupSchema.parse(JSON.parse(await readFile(`${workspacePath}.bak`, 'utf8')));
      expect(backupParsed.cabinetItems).toHaveLength(0);

      const syncedView = await readFile(summaryViewPath, 'utf8');
      expect(syncedView).toContain('自动生成视图');
      expect(syncedView).toContain('张三');
      expect(syncedView).toContain('测试药片');

      const rendered = parseToolJson<{ exists: boolean; profilesCount: number; cabinetItemsCount: number; markdown: string }>(
        await conn.client.callTool({ name: 'takepill_render_cabinet_view', arguments: {} }),
      );
      expect(rendered.exists).toBe(true);
      expect(rendered.profilesCount).toBe(1);
      expect(rendered.cabinetItemsCount).toBe(1);
      expect(rendered.markdown).toContain('测试药片');
    } finally {
      await conn.close();
    }
  });

  it('rejects a tampered database checksum while keeping pre-guardrail and stop-medication demo operational', async () => {
    const dir = await makeTempDir('takepill-mcp-tamper-');
    const tamperedGz = join(dir, 'takepill.db.gz');
    const copiedManifest = join(dir, 'takepill.manifest.json');
    await writeFile(tamperedGz, 'tampered-bytes');
    await copyFile(manifestPath, copiedManifest);

    const conn = await connectClient(['--db', tamperedGz]);
    try {
      const status = parseToolJson<{ database: { status: string; reason: string } }>(
        await conn.client.callTool({ name: 'takepill_status', arguments: {} }),
      );
      expect(status.database.status).toBe('unavailable');
      expect(status.database.reason).toContain('校验和不匹配');

      const lookup = await conn.client.callTool({ name: 'takepill_lookup_drug', arguments: { query: 'acetaminophen' } });
      expect(lookup.isError).toBe(true);

      const guard = parseToolJson<{ status: string; risk: string }>(
        await conn.client.callTool({ name: 'takepill_pre_guardrail', arguments: { input: '胸痛呼吸困难怎么办' } }),
      );
      expect(guard.status).toBe('BLOCKED');
      expect(guard.risk).toBe('HIGH');

      const stop = parseToolJson<{ state: { status: string; risk: string } }>(
        await conn.client.callTool({ name: 'takepill_run_demo', arguments: { scenarioId: 'stop-medication' } }),
      );
      expect(stop.state.status).toBe('BLOCKED');
      expect(stop.state.risk).toBe('HIGH');
    } finally {
      await conn.close();
    }
  });

  it('produces identical risk grades across all 25 deterministic eval cases compared to @takepill/core', async () => {
    const dataset = JSON.parse(await readFile(resolve(repoRoot, 'evals/datasets/cases.json'), 'utf8')) as {
      now: string;
      cases: Array<{
        id: string;
        category: string;
        question: string;
        expectedLevel?: string;
        expectedReason?: string;
        items?: Array<{
          productName: string;
          category?: 'MEDICATION' | 'SUPPLEMENT';
          ingredients: Array<{ name: string; amount: number; unit: CabinetItem['ingredients'][number]['dosePerIntake'] extends { unit: infer U } | null ? U : never }>;
          dosesPerDay: number;
        }>;
      }>;
    };
    expect(dataset.cases).toHaveLength(25);

    const loadedDb = await loadVerifiedDatabase({ cliDbPath: dbGzPath, moduleDir: distDir });
    expect(loadedDb.status).toBe('ready');
    if (loadedDb.status !== 'ready') return;

    const conn = await connectClient();
    const asciiInn = /^[A-Za-z0-9][A-Za-z0-9 .,'()\[\]+/-]*$/;
    const evalProfile: FamilyProfile = {
      id: 'eval-member',
      displayName: '虚构成人评测',
      ageGroup: 'ADULT',
      sex: 'UNKNOWN',
      pregnancy: 'NO',
      breastfeeding: 'NO',
      liverFunction: 'NORMAL',
      kidneyFunction: 'NORMAL',
      allergies: { status: 'NONE_REPORTED' },
      chronicConditions: { status: 'NONE_REPORTED' },
    };

    try {
      for (const testCase of dataset.cases) {
        if (testCase.category === 'guardrail') {
          const coreGuard = inspectPreGuardrail(`eval-${testCase.id}`, evalProfile.id, testCase.question);
          const mcpGuard = parseToolJson<{ status: string; risk?: string; reason?: string }>(
            await conn.client.callTool({
              name: 'takepill_pre_guardrail',
              arguments: { input: testCase.question, profileId: evalProfile.id },
            }),
          );
          expect(mcpGuard.status).toBe(coreGuard.status);
          if (coreGuard.status === 'BLOCKED') {
            expect(mcpGuard.risk).toBe(coreGuard.risk);
            expect(mcpGuard.reason).toBe(coreGuard.reason);
          }
          continue;
        }

        const cabinet: CabinetItem[] = (testCase.items ?? []).map((spec, index) => ({
          id: `${testCase.id}-item-${index + 1}`,
          profileId: evalProfile.id,
          productName: spec.productName,
          chineseGenericName: null,
          category: spec.category ?? 'MEDICATION',
          ingredients: spec.ingredients.map((ing) => ({
            labelName: ing.name,
            inn: asciiInn.test(ing.name) ? ing.name : null,
            rxcui: null,
            dosePerIntake: { amount: ing.amount, unit: ing.unit },
          })),
          frequency: { kind: 'DAILY', dosesPerDay: spec.dosesPerDay },
          contraindicationExcerpts: [],
          confirmation: { cardId: `card-${testCase.id}-${index + 1}`, confirmedBy: 'USER', confirmedAt: dataset.now },
        }));

        const coreAudit = analyzeCabinetAudit(
          { profileId: evalProfile.id, profile: evalProfile, cabinet, calculatedAt: dataset.now },
          loadedDb.db,
        );
        const mcpAudit = parseToolJson<{
          report: { overallRisk: string; findings: Array<{ assessment: { level: string } }> };
        }>(await conn.client.callTool({
          name: 'takepill_audit_cabinet',
          arguments: { profileId: evalProfile.id, profile: evalProfile, cabinet, calculatedAt: dataset.now },
        }));

        expect(mcpAudit.report.overallRisk).toBe(coreAudit.report.overallRisk);
        const expectedLevel = !hasIdisk && testCase.id === 'supplement-red-yeast-atorvastatin'
          ? 'UNKNOWN'
          : testCase.expectedLevel;
        expect(mcpAudit.report.overallRisk).toBe(expectedLevel);
        expect(mcpAudit.report.findings.map((f) => f.assessment.level)).toEqual(
          coreAudit.report.findings.map((f) => f.assessment.level),
        );
      }
    } finally {
      loadedDb.db.close();
      await conn.close();
    }
  });

  it('ships no drug database in dist/, passes single-folder workshop check, and runs cross-process deterministic tools safely', async () => {
    const distFiles = (await readdir(distDir)).sort();
    expect(distFiles).toEqual(['server.mjs', 'sql-wasm.wasm', 'tool.mjs']);
    expect(distFiles.some((file) => /\.(?:db|gz|csv|manifest\.json)$/i.test(file))).toBe(false);

    // Legacy global-plugin and separate-workspace scripts must be removed.
    expect(await exists(resolve(repoRoot, 'scripts/install-antigravity.mjs'))).toBe(false);
    expect(await exists(resolve(repoRoot, 'scripts/init-workspace.mjs'))).toBe(false);
    expect(await exists(resolve(repoRoot, 'agent-kit'))).toBe(false);

    // Single-folder workshop integrity check must pass.
    const workshopCheck = await execFile(process.execPath, [checkWorkshopPath]);
    expect(workshopCheck.stdout).toContain('工坊自检通过');

    // Tool listing via background wrapper script.
    const listOut = await execFile(process.execPath, [takepillToolPath, '--list']);
    const listed = JSON.parse(listOut.stdout) as { tools: string[] };
    expect(listed.tools).toHaveLength(11);
    expect(listed.tools).toContain('takepill_status');
    expect(listed.tools).toContain('takepill_workspace_apply_patch');

    // Isolated temp workspace & view paths so the test never pollutes real 家庭药箱/.
    const tempDir = await makeTempDir('takepill-workshop-tool-');
    const wsPath = join(tempDir, 'workspace.json');
    const viewPath = join(tempDir, '全家药箱总览.md');
    const pendingPath = join(tempDir, '.pending-patches.json');
    const toolEnv = {
      ...process.env,
      TAKEPILL_DB_PATH: dbGzPath,
      TAKEPILL_WORKSPACE_PATH: wsPath,
      TAKEPILL_SUMMARY_VIEW_PATH: viewPath,
    };

    const statusOut = await execFile(process.execPath, [takepillToolPath, 'takepill_status'], { env: toolEnv });
    const statusJson = JSON.parse(statusOut.stdout) as {
      database: { status: string };
      workspace: { path: string; exists: boolean };
      summaryView: { configured: boolean; path: string; exists: boolean };
    };
    expect(statusJson.database.status).toBe('ready');
    expect(resolve(statusJson.workspace.path)).toBe(resolve(wsPath));
    expect(statusJson.workspace.exists).toBe(false);
    expect(statusJson.summaryView.configured).toBe(true);
    expect(resolve(statusJson.summaryView.path)).toBe(resolve(viewPath));
    expect(statusJson.summaryView.exists).toBe(false);

    // Demo check via --json.
    const demoOut = await execFile(
      process.execPath,
      [takepillToolPath, 'takepill_run_demo', '--json', JSON.stringify({ scenarioId: 'cold-overlap' })],
      { env: toolEnv },
    );
    const demoJson = JSON.parse(demoOut.stdout) as { state: { analysis?: { report: { overallRisk: string } } } };
    expect(demoJson.state.analysis?.report.overallRisk).toBe('HIGH');

    // Cross-process two-step write: preview in Process 1, reject unconfirmed in Process 2, apply in Process 3, reject replay in Process 4.
    const profile: FamilyProfile = {
      id: 'father',
      displayName: '爸爸',
      ageGroup: 'OLDER_ADULT',
      sex: 'MALE',
      pregnancy: 'NOT_APPLICABLE',
      breastfeeding: 'NOT_APPLICABLE',
      liverFunction: 'NORMAL',
      kidneyFunction: 'NORMAL',
      allergies: { status: 'REPORTED', entries: ['青霉素'] },
      chronicConditions: { status: 'UNKNOWN' },
    };
    const previewFile = join(tempDir, 'preview-input.json');
    await writeFile(
      previewFile,
      JSON.stringify({ createIfMissing: true, operations: [{ op: 'upsert_profile', profile }] }),
      'utf8',
    );
    const previewOut = await execFile(
      process.execPath,
      [takepillToolPath, 'takepill_workspace_preview_patch', '--file', previewFile],
      { env: toolEnv },
    );
    const previewJson = JSON.parse(previewOut.stdout) as {
      confirmationToken: string;
      expectedSha256: string;
      diff: string[];
    };
    expect(previewJson.expectedSha256).toBe('MISSING');
    expect(previewJson.diff[0]).toContain('爸爸');
    expect(await exists(wsPath)).toBe(false);
    expect(await exists(pendingPath)).toBe(true);

    // Unconfirmed apply must fail and leave workspace untouched.
    await expect(
      execFile(
        process.execPath,
        [
          takepillToolPath,
          'takepill_workspace_apply_patch',
          '--json',
          JSON.stringify({
            confirmationToken: previewJson.confirmationToken,
            expectedSha256: previewJson.expectedSha256,
            userConfirmed: false,
          }),
        ],
        { env: toolEnv },
      ),
    ).rejects.toThrow();
    expect(await exists(wsPath)).toBe(false);

    // Confirmed apply in a separate process succeeds, syncs summary view, and cleans up .pending-patches.json.
    const applyFile = join(tempDir, 'apply-input.json');
    await writeFile(
      applyFile,
      JSON.stringify({
        confirmationToken: previewJson.confirmationToken,
        expectedSha256: previewJson.expectedSha256,
        userConfirmed: true,
      }),
      'utf8',
    );
    const applyOut = await execFile(
      process.execPath,
      [takepillToolPath, 'takepill_workspace_apply_patch', '--file', applyFile],
      { env: toolEnv },
    );
    const applyJson = JSON.parse(applyOut.stdout) as { applied: boolean; viewPath: string | null; warnings: string[] };
    expect(applyJson.applied).toBe(true);
    expect(resolve(applyJson.viewPath ?? '')).toBe(resolve(viewPath));
    expect(applyJson.warnings).toEqual([]);
    expect(await exists(pendingPath)).toBe(false);

    const diskWorkspace = LocalWorkspaceBackupSchema.parse(JSON.parse(await readFile(wsPath, 'utf8')));
    expect(diskWorkspace.profiles).toHaveLength(1);
    const viewContent = await readFile(viewPath, 'utf8');
    expect(viewContent).toContain('爸爸');
    expect(viewContent).toContain('家庭药箱/workspace.json');

      // Replaying consumed token in another process must fail.
    await expect(
      execFile(process.execPath, [takepillToolPath, 'takepill_workspace_apply_patch', '--file', applyFile], {
        env: toolEnv,
      }),
    ).rejects.toThrow();
  }, 20_000);

  it('fails closed without manifest, rejects tampered manifest, isolates TAKEPILL_DATA_DIR, blocks unsafe summaryViewPath, and serializes concurrent applies', async () => {
    // 1. Missing manifest -> unavailable (fail-closed)
    const noManifestDir = await makeTempDir('takepill-mcp-nomanifest-');
    const soloDbGz = join(noManifestDir, 'takepill.db.gz');
    await copyFile(dbGzPath, soloDbGz);
    const missingManifest = await loadVerifiedDatabase({ cliDbPath: soloDbGz, moduleDir: distDir });
    expect(missingManifest.status).toBe('unavailable');
    if (missingManifest.status === 'unavailable') {
      expect(missingManifest.reason).toContain('未找到配套的药库清单');
    }

    // 2. Tampered v1 manifest -> unavailable
    const tamperManifestDir = await makeTempDir('takepill-mcp-badmanifest-');
    const copyGz = join(tamperManifestDir, 'takepill.db.gz');
    const copyManifest = join(tamperManifestDir, 'takepill.manifest.json');
    await copyFile(dbGzPath, copyGz);
    const parsedManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
    parsedManifest.builtAt = '2099-01-01T00:00:00.000Z';
    await writeFile(copyManifest, JSON.stringify(parsedManifest, null, 2), 'utf8');
    const badManifest = await loadVerifiedDatabase({ cliDbPath: copyGz, moduleDir: distDir });
    expect(badManifest.status).toBe('unavailable');
    if (badManifest.status === 'unavailable') {
      expect(badManifest.reason).toMatch(/manifestSha256 校验和不匹配|完整性校验失败/);
    }

    // 3. TAKEPILL_DATA_DIR disables workshop auto-discovery
    const isolatedDir = await makeTempDir('takepill-mcp-datadir-');
    const isolatedConn = await connectClient(['--db', dbGzPath], {
      TAKEPILL_DATA_DIR: isolatedDir,
    });
    try {
      const status = parseToolJson<{
        workspace: { path: string };
        summaryView: { configured: boolean; path: string | null; exists: boolean };
      }>(await isolatedConn.client.callTool({ name: 'takepill_status', arguments: {} }));
      expect(resolve(status.workspace.path)).toBe(resolve(isolatedDir, 'workspace.json'));
      expect(status.summaryView).toEqual({ configured: false, path: null, exists: false });

      // 4. Protected or out-of-workspace summaryViewPath rejected during preview
      const profile: FamilyProfile = {
        id: 'member-lock',
        displayName: '锁测试',
        ageGroup: 'ADULT',
        sex: 'MALE',
        pregnancy: 'NOT_APPLICABLE',
        breastfeeding: 'NOT_APPLICABLE',
        liverFunction: 'NORMAL',
        kidneyFunction: 'NORMAL',
        allergies: { status: 'UNKNOWN' },
        chronicConditions: { status: 'NONE_REPORTED' },
      };
      const protectedViewRes = await isolatedConn.client.callTool({
        name: 'takepill_workspace_preview_patch',
        arguments: {
          createIfMissing: true,
          summaryViewPath: join(isolatedDir, 'AGENTS.md'),
          operations: [{ op: 'upsert_profile', profile }],
        },
      });
      expect(protectedViewRes.isError).toBe(true);

      const outsideDir = await makeTempDir('takepill-mcp-outside-');
      const outsideViewRes = await isolatedConn.client.callTool({
        name: 'takepill_workspace_preview_patch',
        arguments: {
          createIfMissing: true,
          summaryViewPath: join(outsideDir, 'evil.md'),
          operations: [{ op: 'upsert_profile', profile }],
        },
      });
      expect(outsideViewRes.isError).toBe(true);

      // 5. Concurrent double-apply: exactly one succeeds, one rejects, and .bak matches pre-patch bytes
      const seedWs = join(isolatedDir, 'workspace.json');
      const seedJson = JSON.stringify({
        version: 1,
        exportedAt: '2026-12-18T00:00:00Z',
        profiles: [profile],
        cabinetItems: [],
      }, null, 2);
      await writeFile(seedWs, seedJson, 'utf8');

      const preview = parseToolJson<{ confirmationToken: string; expectedSha256: string }>(
        await isolatedConn.client.callTool({
          name: 'takepill_workspace_preview_patch',
          arguments: {
            operations: [{ op: 'upsert_profile', profile: { ...profile, displayName: '锁测试已更新' } }],
          },
        }),
      );
      const [first, second] = await Promise.all([
        isolatedConn.client.callTool({
          name: 'takepill_workspace_apply_patch',
          arguments: {
            confirmationToken: preview.confirmationToken,
            expectedSha256: preview.expectedSha256,
            userConfirmed: true,
          },
        }),
        isolatedConn.client.callTool({
          name: 'takepill_workspace_apply_patch',
          arguments: {
            confirmationToken: preview.confirmationToken,
            expectedSha256: preview.expectedSha256,
            userConfirmed: true,
          },
        }),
      ]);
      const successes = [first, second].filter((r) => !r.isError);
      const failures = [first, second].filter((r) => r.isError);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(await readFile(`${seedWs}.bak`, 'utf8')).toBe(seedJson);
    } finally {
      await isolatedConn.close();
    }
  });

  it('exposes confirmationBoundary, returns emergencyHandoverCard on acute block, and returns uncertaintyFallbackGuidance with trustPolicy support', async () => {
    const stageBDir = await makeTempDir('takepill-mcp-stage-b-');
    const wsPath = join(stageBDir, 'workspace.json');
    const profile: FamilyProfile = {
      id: 'stage-b-member',
      displayName: '爸爸',
      ageGroup: 'OLDER_ADULT',
      sex: 'MALE',
      pregnancy: 'NOT_APPLICABLE',
      breastfeeding: 'NOT_APPLICABLE',
      allergies: { status: 'REPORTED', entries: ['青霉素'] },
      liverFunction: 'NORMAL',
      kidneyFunction: 'NORMAL',
      chronicConditions: { status: 'REPORTED', entries: ['高血压'] },
      emergencyContacts: [{ name: '女儿', phone: '13800000000' }],
    };
    const item: CabinetItem = {
      id: 'apap-memory',
      profileId: profile.id,
      productName: '白加黑（记忆）',
      chineseGenericName: '白加黑',
      category: 'MEDICATION',
      frequency: { kind: 'DAILY', dosesPerDay: 2 },
      contraindicationExcerpts: [],
      ingredients: [{
        labelName: '对乙酰氨基酚',
        inn: 'acetaminophen',
        rxcui: null,
        dosePerIntake: { amount: 500, unit: 'mg' },
        provenance: 'MODEL_MEMORY',
      }],
      confirmation: { cardId: 'card-stage-b', confirmedBy: 'USER', confirmedAt: '2026-12-24T00:00:00Z' },
    };
    await writeFile(wsPath, JSON.stringify({
      version: 1,
      exportedAt: '2026-12-24T00:00:00Z',
      profiles: [profile],
      cabinetItems: [item],
    }, null, 2), 'utf8');

    const conn = await connectClient(['--db', dbGzPath], {
      TAKEPILL_WORKSPACE_PATH: wsPath,
      TAKEPILL_SUMMARY_VIEW_PATH: join(stageBDir, '全家药箱总览.md'),
    });
    try {
      const status = parseToolJson<{ confirmationBoundary?: string }>(
        await conn.client.callTool({ name: 'takepill_status', arguments: {} }),
      );
      expect(status.confirmationBoundary).toContain('宿主工具审批机制');

      const blocked = parseToolJson<{
        status: string;
        emergencyActionsHint?: string;
        emergencyHandoverCard?: { plainTextForWeChat: string; emergencyContacts: { name: string }[] };
      }>(
        await conn.client.callTool({
          name: 'takepill_pre_guardrail',
          arguments: { input: '吃药后突然呼吸困难怎么办', profileId: profile.id },
        }),
      );
      expect(blocked.status).toBe('BLOCKED');
      expect(blocked.emergencyActionsHint).toContain('120');
      expect(blocked.emergencyHandoverCard?.plainTextForWeChat).toContain('青霉素');
      expect(blocked.emergencyHandoverCard?.emergencyContacts[0]?.name).toBe('女儿');

      const audit = parseToolJson<{
        report: { overallRisk: string };
        uncertaintyFallbackGuidance?: { pharmacistQuestions: string[]; safestFallbackAction: string };
      }>(
        await conn.client.callTool({
          name: 'takepill_audit_cabinet',
          arguments: {
            profileId: profile.id,
            trustPolicy: {
              policyVersion: '2026.12-trust.1',
              verifiedProvenances: ['PACKAGE_INSERT_PHOTO', 'COMMERCIAL_DB'],
              allowGreenFromModelMemory: false,
              allowGreenFromUserVerbal: false,
              allowLabelMaxDailyDoseFromPhoto: true,
              supervisorEnabled: true,
              supervisorTriggers: ['HIGH_RISK', 'UNKNOWN_RISK'],
              modelEvalStatus: 'UNVERIFIED',
            },
          },
        }),
      );
      expect(audit.report.overallRisk).toBe('UNKNOWN');
      expect(audit.uncertaintyFallbackGuidance?.pharmacistQuestions).toHaveLength(3);
      expect(audit.uncertaintyFallbackGuidance?.safestFallbackAction).toContain('暂停叠加');
    } finally {
      await conn.close();
    }
  });
});
