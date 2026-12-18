import { execFile as execFileCallback } from 'node:child_process';
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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
const dbGzPath = resolve(repoRoot, 'packages/core/assets/takepill.db.gz');
const manifestPath = resolve(repoRoot, 'packages/core/assets/takepill.manifest.json');
const installerPath = resolve(repoRoot, 'scripts/install-antigravity.mjs');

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
  it('lists all 10 takepill_* tools, reports ready status, and executes all 4 demo scenarios', async () => {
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
        'takepill_run_demo',
        'takepill_status',
        'takepill_workspace_apply_patch',
        'takepill_workspace_preview_patch',
      ]);

      const status = parseToolJson<{
        ruleVersion: string;
        database: { status: string; metadata?: { databaseVersion?: string }; manifestSummary?: { manifestVersion?: number } };
        disclaimer: string;
      }>(await conn.client.callTool({ name: 'takepill_status', arguments: {} }));
      expect(status.ruleVersion).toBe('2026.12-m1b.2');
      expect(status.database.status).toBe('ready');
      expect(status.database.metadata?.databaseVersion).toBe('db-v2-a3f05ef4f97f');
      expect(status.disclaimer).toContain('急救服务');

      const cold = parseToolJson<{ state: { status: string; analysis?: { report: { overallRisk: string } } } }>(
        await conn.client.callTool({ name: 'takepill_run_demo', arguments: { scenarioId: 'cold-overlap' } }),
      );
      expect(cold.state.status).toBe('COMPLETE');
      expect(cold.state.analysis?.report.overallRisk).toBe('HIGH');

      const statin = parseToolJson<{ state: { analysis?: { report: { overallRisk: string } } } }>(
        await conn.client.callTool({ name: 'takepill_run_demo', arguments: { scenarioId: 'statin-red-yeast' } }),
      );
      expect(statin.state.analysis?.report.overallRisk).toBe('MODERATE');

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

  it('enforces two-step workspace preview/apply with token verification, stale-file guard, and .bak backup', async () => {
    const dir = await makeTempDir('takepill-mcp-ws-');
    const workspacePath = join(dir, 'workspace.json');
    const conn = await connectClient();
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
      const applied3 = parseToolJson<{ applied: boolean; backupPath: string | null }>(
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
      const backupParsed = LocalWorkspaceBackupSchema.parse(JSON.parse(await readFile(`${workspacePath}.bak`, 'utf8')));
      expect(backupParsed.cabinetItems).toHaveLength(0);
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
        expect(mcpAudit.report.overallRisk).toBe(testCase.expectedLevel);
        expect(mcpAudit.report.findings.map((f) => f.assessment.level)).toEqual(
          coreAudit.report.findings.map((f) => f.assessment.level),
        );
      }
    } finally {
      loadedDb.db.close();
      await conn.close();
    }
  });

  it('ships no drug database in dist/, keeps rules/AGENTS.md concise, and passes temp install check', async () => {
    const distFiles = (await readdir(distDir)).sort();
    expect(distFiles).toEqual(['server.mjs', 'sql-wasm.wasm']);

    const rulesText = await readFile(resolve(repoRoot, 'agent-kit/rules/AGENTS.md'), 'utf8');
    expect(rulesText.trim().split(/\r?\n/).length).toBeLessThanOrEqual(15);

    const tempRoot = await makeTempDir('takepill-plugin-install-');
    const targetPluginDir = join(tempRoot, 'takepill');
    const fakeDbPath = join(tempRoot, 'custom.db.gz');
    await writeFile(fakeDbPath, 'placeholder');

    await execFile(process.execPath, [installerPath, '--target', targetPluginDir, '--db', fakeDbPath]);

    const installedEntries = (await readdir(targetPluginDir)).sort();
    expect(installedEntries).toEqual(['README.md', 'assets', 'mcp_config.json', 'plugin.json', 'rules', 'server', 'skills']);

    const pluginJson = JSON.parse(await readFile(join(targetPluginDir, 'plugin.json'), 'utf8')) as { name: string };
    expect(pluginJson.name).toBe('takepill');

    const mcpConfig = JSON.parse(await readFile(join(targetPluginDir, 'mcp_config.json'), 'utf8')) as {
      mcpServers: { 'takepill-safety': { command: string; args: string[]; env: { TAKEPILL_DB_PATH: string } } };
    };
    expect(mcpConfig.mcpServers['takepill-safety'].command).toBe('node');
    expect(mcpConfig.mcpServers['takepill-safety'].args[0]).toContain('/server/server.mjs');
    expect(mcpConfig.mcpServers['takepill-safety'].env.TAKEPILL_DB_PATH).toContain('/custom.db.gz');

    const serverFiles = (await readdir(join(targetPluginDir, 'server'))).sort();
    expect(serverFiles).toEqual(['server.mjs', 'sql-wasm.wasm']);
  });
});
