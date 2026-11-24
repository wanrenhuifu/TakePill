import { readFile, readdir, stat } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = resolve(root, 'apps/web-edge/dist');
const sqliteHeader = 'SQLite format 3\u0000';
const gzipMagic = [0x1f, 0x8b] as const;
const maxGzBytes = 10 * 1024 * 1024;
const files = [
  'index.html', 'manifest.webmanifest', 'assets/pillclear.db.gz', 'assets/sql-wasm.js', 'assets/sql-wasm.wasm',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png',
];
for (const file of files) {
  const path = resolve(dist, file);
  const info = await stat(path);
  if (info.size === 0) throw new Error(`构建产物为空：${file}`);
  console.log(`${file}: ${info.size} bytes`);
}

const gz = await readFile(resolve(dist, 'assets/pillclear.db.gz'));
if (gz[0] !== gzipMagic[0] || gz[1] !== gzipMagic[1]) throw new Error('构建产物 pillclear.db.gz 缺少 gzip 魔数');
if (gz.byteLength >= maxGzBytes) throw new Error(`构建产物 pillclear.db.gz 体积 ${gz.byteLength} 字节超出 10 MiB 预算`);
const bytes = gunzipSync(gz);
if (bytes.byteLength < 16 || bytes.subarray(0, 16).toString('latin1') !== sqliteHeader) throw new Error('构建产物 gzip 解压后不是 SQLite 数据库');
console.log(`assets/pillclear.db.gz: ${gz.byteLength} bytes gzip -> ${bytes.byteLength} bytes SQLite`);

const uncompressed = (await readdir(resolve(dist, 'assets'))).filter((entry) => entry.endsWith('.db'));
if (uncompressed.length > 0) throw new Error(`dist 不应包含未压缩 .db 文件：${uncompressed.join(', ')}`);
