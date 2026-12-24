import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const desktopRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);

function parseExeArg(argv: readonly string[]): string | null {
  const index = argv.indexOf('--exe');
  if (index >= 0 && argv[index + 1]) {
    return resolve(desktopRoot, argv[index + 1]!);
  }
  return null;
}

const exeArg = parseExeArg(process.argv.slice(2));
const command = exeArg ?? String(require('electron'));
const args = exeArg ? [] : ['.'];

const child = spawn(command, args, {
  cwd: desktopRoot,
  env: {
    ...process.env,
    TAKEPILL_SMOKE_TEST: '1',
    ELECTRON_ENABLE_LOGGING: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let combined = '';
let okPayload: string | null = null;

child.stdout.on('data', (chunk: Buffer) => {
  const text = chunk.toString('utf8');
  combined += text;
  const match = /\[TAKEPILL_DESKTOP_SMOKE_OK\]\s*(\{.*\})/.exec(combined);
  if (match?.[1]) okPayload = match[1];
  process.stdout.write(text);
});

child.stderr.on('data', (chunk: Buffer) => {
  const text = chunk.toString('utf8');
  combined += text;
  process.stderr.write(text);
});

const timeout = setTimeout(() => {
  child.kill('SIGTERM');
  console.error('桌面端冒烟测试超时（35 秒）。');
  process.exit(1);
}, 35_000);

child.on('exit', (code) => {
  clearTimeout(timeout);
  if (code !== 0 || !okPayload) {
    console.error(`桌面端冒烟测试失败（exit=${code ?? 'null'}）。`);
    process.exit(1);
  }
  const parsed = JSON.parse(okPayload) as {
    dbReady?: boolean;
    warfarinCount?: number;
    consoleErrors?: number;
    hasShell?: boolean;
  };
  if (!parsed.dbReady || !parsed.hasShell || (parsed.warfarinCount ?? 0) <= 0 || (parsed.consoleErrors ?? 1) !== 0) {
    console.error(`桌面端冒烟断言未通过：${okPayload}`);
    process.exit(1);
  }
  console.log(`桌面端冒烟验收通过：${okPayload}`);
});
