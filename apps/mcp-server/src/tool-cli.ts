import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANDATORY_DISCLAIMER } from '@takepill/core';
import { loadVerifiedDatabase, type LoadedDatabaseState } from './database.js';
import { executeTakePillTool, TAKEPILL_TOOL_NAMES } from './tools.js';
import { WorkspacePatchManager } from './workspace.js';

interface ParsedRunnerArgs {
  readonly listOnly: boolean;
  readonly useStdin: boolean;
  readonly toolName: string | null;
  readonly jsonInline: string | null;
  readonly jsonFile: string | null;
  readonly cliDbPath?: string;
}

const DB_FREE_TOOLS = new Set<string>([
  'takepill_pre_guardrail',
  'takepill_render_cabinet_view',
  'takepill_workspace_apply_patch',
]);

function parseArgs(argv: readonly string[]): ParsedRunnerArgs {
  let listOnly = false;
  let useStdin = false;
  let toolName: string | null = null;
  let jsonInline: string | null = null;
  let jsonFile: string | null = null;
  let cliDbPath: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--list' || arg === '--help' || arg === '-h') {
      listOnly = true;
    } else if (arg === '--stdin') {
      useStdin = true;
    } else if (arg === '--json') {
      const next = argv[i + 1];
      if (next === undefined) throw new Error('参数 --json 需要紧跟 JSON 字符串。');
      jsonInline = next;
      i += 1;
    } else if (arg.startsWith('--json=')) {
      jsonInline = arg.slice(7);
    } else if (arg === '--file') {
      const next = argv[i + 1];
      if (!next) throw new Error('参数 --file 需要提供 JSON 文件路径。');
      jsonFile = next;
      i += 1;
    } else if (arg.startsWith('--file=')) {
      jsonFile = arg.slice(7);
    } else if (arg === '--db') {
      const next = argv[i + 1];
      if (!next) throw new Error('参数 --db 需要提供药库文件路径。');
      cliDbPath = next;
      i += 1;
    } else if (arg.startsWith('--db=')) {
      cliDbPath = arg.slice(5);
      if (!cliDbPath) throw new Error('参数 --db= 不能为空。');
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数：${arg}`);
    } else if (toolName === null) {
      toolName = arg;
    } else {
      throw new Error(`收到多余的位置参数：${arg}`);
    }
  }

  return { listOnly, useStdin, toolName, jsonInline, jsonFile, ...(cliDbPath ? { cliDbPath } : {}) };
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readPayload(parsed: ParsedRunnerArgs): Promise<unknown> {
  const sources = Number(parsed.jsonInline !== null) + Number(parsed.jsonFile !== null) + Number(parsed.useStdin);
  if (sources > 1) {
    throw new Error('不能同时传入 --json、--file 与 --stdin。');
  }
  if (parsed.jsonFile !== null) {
    const raw = await readFile(parsed.jsonFile, 'utf8');
    return raw.trim() ? JSON.parse(raw) : {};
  }
  if (parsed.jsonInline !== null) {
    return parsed.jsonInline.trim() ? JSON.parse(parsed.jsonInline) : {};
  }
  if (parsed.useStdin) {
    const stdinText = await readStdinText();
    return stdinText.trim() ? JSON.parse(stdinText) : {};
  }
  return {};
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.listOnly) {
    process.stdout.write(`${JSON.stringify({ tools: TAKEPILL_TOOL_NAMES }, null, 2)}\n`);
    return;
  }
  if (!parsed.toolName) {
    throw new Error(`请提供工具名。支持的工具：${TAKEPILL_TOOL_NAMES.join(', ')}`);
  }

  const payload = await readPayload(parsed);
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const database: LoadedDatabaseState = DB_FREE_TOOLS.has(parsed.toolName)
    ? { status: 'unavailable', reason: '该工具无需加载本地药库。', checkedPaths: [], manifestPath: null }
    : await loadVerifiedDatabase({ cliDbPath: parsed.cliDbPath, moduleDir });
  const patchManager = new WorkspacePatchManager({
    persistPendingFile: process.env.TAKEPILL_PENDING_STORE !== 'memory',
  });

  try {
    const result = await executeTakePillTool(parsed.toolName, payload, { database, patchManager });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    if (database.status === 'ready') {
      database.db.close();
    }
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stdout.write(`${JSON.stringify({ isError: true, error: message, disclaimer: MANDATORY_DISCLAIMER }, null, 2)}\n`);
  process.exit(1);
});
