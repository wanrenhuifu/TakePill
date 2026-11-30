import { readFile, readdir, stat } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = resolve(root, 'apps/web-edge/dist');
const sqliteHeader = 'SQLite format 3\u0000';
const gzipMagic = [0x1f, 0x8b] as const;
const maxGzBytes = 10 * 1024 * 1024;
const homepage = 'https://takepill.pages.dev/';
const files = [
  'index.html', '_worker.js', '_routes.json', '_headers', 'manifest.webmanifest', 'robots.txt', 'sitemap.xml',
  'assets/takepill.db.gz', 'assets/sql-wasm.js', 'assets/sql-wasm.wasm',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png',
];
for (const file of files) {
  const path = resolve(dist, file);
  const info = await stat(path);
  if (info.size === 0) throw new Error(`构建产物为空：${file}`);
  console.log(`${file}: ${info.size} bytes`);
}

const routes = JSON.parse(await readFile(resolve(dist, '_routes.json'), 'utf8')) as {
  version?: number; include?: unknown[]; exclude?: unknown[];
};
if (routes.version !== 1 || !Array.isArray(routes.include) || routes.include.length !== 2 ||
    !routes.include.includes('/health') || !routes.include.includes('/api/*') ||
    !Array.isArray(routes.exclude) || routes.exclude.length !== 0) {
  throw new Error('Pages 路由只能将 /health 和 /api/* 交给 Worker。');
}

const headers = await readFile(resolve(dist, '_headers'), 'utf8');
if (!/^\/\*\.wasm\r?\n[ \t]+Content-Type: application\/wasm\r?$/m.test(headers)) {
  throw new Error('Pages 静态响应头缺少 WASM MIME 类型规则。');
}

const headerBlocks = headers.split(/\r?\n(?=\S)/).map((block) => block.trimEnd().split(/\r?\n/));
for (const [url, expected] of [
  ['/robots.txt', 'Content-Type: text/plain; charset=utf-8'],
  ['/sitemap.xml', 'Content-Type: application/xml; charset=utf-8'],
  [homepage, `Link: <${homepage}>; rel="canonical"`],
] as const) {
  if (!headerBlocks.some(([pattern, ...fields]) => pattern === url && fields.some((field) => field.trim() === expected))) {
    throw new Error(`Pages 静态响应头 ${url} 缺少 ${expected}`);
  }
}

const robots = await readFile(resolve(dist, 'robots.txt'), 'utf8');
if (!/^User-agent: \*\r?$/m.test(robots) || !robots.split(/\r?\n/).includes(`Sitemap: ${homepage}sitemap.xml`)) {
  throw new Error('robots.txt 缺少默认爬虫规则或正式站点地图地址。');
}

const sitemap = await readFile(resolve(dist, 'sitemap.xml'), 'utf8');
const sitemapUrls = Array.from(sitemap.matchAll(/<loc>(.*?)<\/loc>/g), (match) => match[1]);
if (!sitemap.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">') ||
    sitemapUrls.length !== 1 || sitemapUrls[0] !== homepage) {
  throw new Error('sitemap.xml 应只列出 TakePill 正式首页。');
}

const html = await readFile(resolve(dist, 'index.html'), 'utf8');
if (!html.includes(`<link rel="canonical" href="${homepage}"`)) {
  throw new Error('首页 canonical 与站点地图地址不一致。');
}

const { default: worker } = await import(pathToFileURL(resolve(dist, '_worker.js')).href) as {
  default: { fetch(request: Request): Response | Promise<Response> };
};
if (typeof worker?.fetch !== 'function') throw new Error('Pages Worker 缺少默认导出的 fetch 处理函数。');
for (const [path, expected] of [['/health', 200], ['/api/health', 200], ['/api/knowledge/openfda/label', 400], ['/api/proxy', 405]] as const) {
  const response = await worker.fetch(new Request(`https://takepill.invalid${path}`));
  if (response.status !== expected) throw new Error(`Pages Worker ${path}: 期望 HTTP ${expected}，实际 ${response.status}`);
  await response.body?.cancel();
}

const gz = await readFile(resolve(dist, 'assets/takepill.db.gz'));
if (gz[0] !== gzipMagic[0] || gz[1] !== gzipMagic[1]) throw new Error('构建产物 takepill.db.gz 缺少 gzip 魔数');
if (gz.byteLength >= maxGzBytes) throw new Error(`构建产物 takepill.db.gz 体积 ${gz.byteLength} 字节超出 10 MiB 预算`);
const bytes = gunzipSync(gz);
if (bytes.byteLength < 16 || bytes.subarray(0, 16).toString('latin1') !== sqliteHeader) throw new Error('构建产物 gzip 解压后不是 SQLite 数据库');
console.log(`assets/takepill.db.gz: ${gz.byteLength} bytes gzip -> ${bytes.byteLength} bytes SQLite`);

const uncompressed = (await readdir(resolve(dist, 'assets'))).filter((entry) => entry.endsWith('.db'));
if (uncompressed.length > 0) throw new Error(`dist 不应包含未压缩 .db 文件：${uncompressed.join(', ')}`);
