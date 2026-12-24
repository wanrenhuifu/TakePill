import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadVerifiedDatabase } from './database.js';
import { createTakePillMcpServer } from './server.js';

interface CliFlags {
  readonly dbPath?: string;
  readonly help: boolean;
  readonly version: boolean;
}

function parseFlags(argv: readonly string[]): CliFlags {
  let dbPath: string | undefined;
  let help = false;
  let version = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--version' || arg === '-v') version = true;
    else if (arg === '--db') {
      const next = argv[index + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('参数 --db 需要提供一个路径。');
      }
      dbPath = next;
      index += 1;
    } else if (arg.startsWith('--db=')) {
      dbPath = arg.slice(5);
      if (!dbPath) throw new Error('参数 --db= 不能为空。');
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return { ...(dbPath ? { dbPath } : {}), help, version };
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.help) {
    process.stderr.write(
      'TakePill stdio MCP Server (v0.1.0)\n用法: node server.mjs [--db <path-to-takepill.db.gz|takepill.db>]\n',
    );
    return;
  }
  if (flags.version) {
    process.stderr.write('takepill-mcp 0.1.0\n');
    return;
  }

  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const database = await loadVerifiedDatabase({
    cliDbPath: flags.dbPath,
    moduleDir,
  });

  if (database.status === 'ready') {
    process.stderr.write(`[takepill-mcp] 已加载并校验药库：${database.dbPath}\n`);
  } else {
    process.stderr.write(`[takepill-mcp] 警告：药库未就绪（${database.reason}）\n`);
  }

  const server = createTakePillMcpServer({ database });
  const transport = new StdioServerTransport();

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try {
      await server.close();
    } finally {
      if (database.status === 'ready') database.db.close();
    }
  };

  process.once('SIGINT', () => { void shutdown().then(() => process.exit(0), () => process.exit(1)); });
  process.once('SIGTERM', () => { void shutdown().then(() => process.exit(0), () => process.exit(1)); });

  await server.connect(transport);
}

main().catch((error) => {
  process.stderr.write(`[takepill-mcp] 启动失败：${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
