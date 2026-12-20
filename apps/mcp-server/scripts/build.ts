import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(root, 'dist');

const sqlJsEntry = require.resolve('sql.js');
const wasmSource = resolve(dirname(sqlJsEntry), 'sql-wasm.wasm');
const wasmTarget = resolve(distDir, 'sql-wasm.wasm');

const bannerJs = [
  '#!/usr/bin/env node',
  "import { createRequire as __takepillCreateRequire } from 'node:module';",
  "import { dirname as __takepillDirname } from 'node:path';",
  "import { fileURLToPath as __takepillFileURLToPath } from 'node:url';",
  'const require = __takepillCreateRequire(import.meta.url);',
  'const __filename = __takepillFileURLToPath(import.meta.url);',
  'const __dirname = __takepillDirname(__filename);',
].join('\n');

await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

await Promise.all([
  build({
    entryPoints: [resolve(root, 'src', 'index.ts')],
    outfile: resolve(distDir, 'server.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: false,
    logLevel: 'warning',
    banner: { js: bannerJs },
  }),
  build({
    entryPoints: [resolve(root, 'src', 'tool-cli.ts')],
    outfile: resolve(distDir, 'tool.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: false,
    logLevel: 'warning',
    banner: { js: bannerJs },
  }),
]);

await copyFile(wasmSource, wasmTarget);

const files = (await readdir(distDir)).sort();
const expected = ['server.mjs', 'sql-wasm.wasm', 'tool.mjs'];
if (JSON.stringify(files) !== JSON.stringify(expected)) {
  throw new Error(`打包产物校验失败：期望仅包含 ${expected.join(', ')}，实际为 ${files.join(', ')}`);
}
if (files.some((name) => /\.(?:db|gz|csv|manifest\.json)$/i.test(name))) {
  throw new Error('安全红线：apps/mcp-server/dist 严禁包含任何药库或原始数据文件');
}

process.stderr.write(`[build] Built apps/mcp-server/dist: ${files.join(', ')}\n`);
