import { copyFile, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
// Web 端只分发 gzip 压缩后的只读药库；Node 测试与 evals 继续读取 packages/core/assets/pillclear.db。
const source = resolve(root, 'packages/core/assets/pillclear.db.gz');
const assetsDir = resolve(root, 'apps/web-edge/public/assets');
const target = resolve(assetsDir, 'pillclear.db.gz');
const resolvePackage = createRequire(import.meta.url).resolve;
const jsSource = resolvePackage('sql.js/dist/sql-wasm.js');
const wasmSource = resolve(dirname(jsSource), 'sql-wasm.wasm');
const jsTarget = resolve(assetsDir, 'sql-wasm.js');
const wasmTarget = resolve(assetsDir, 'sql-wasm.wasm');
const gzipMagic = [0x1f, 0x8b] as const;

const bytes = await readFile(source);
if (bytes[0] !== gzipMagic[0] || bytes[1] !== gzipMagic[1]) throw new Error('pillclear.db.gz 不是 gzip 文件，请先运行 build-db');
await mkdir(assetsDir, { recursive: true });
// 清掉历史遗留的未压缩 .db，确保 Vite 构建产物 dist 中不再出现 .db。
for (const entry of await readdir(assetsDir)) {
  if (entry.endsWith('.db')) await rm(resolve(assetsDir, entry), { force: true });
}
await copyFile(source, target);
await copyFile(wasmSource, wasmTarget);
await copyFile(jsSource, jsTarget);
console.log(`Copied gzip SQLite asset: ${bytes.byteLength} bytes`);
