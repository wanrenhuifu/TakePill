import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import initSqlJs from 'sql.js';
import { build } from 'vite';
import { analyzeCabinetAudit, DEMO_PROFILE, openDatabase, runDemoScenario } from '@takepill/core/browser';
import { publicSupplementExample } from '../../../packages/ui/src/demo/scenarios';
import {
  assertGzBudget, databaseVersionFor, ddinterPaths, gzipDatabase,
  REQUIRED_INDEXES, SCHEMA_VERSION, sha256Hex,
} from '../../../scripts/build-db/src/artifacts';
import { createSchema, insertDDInter } from '../../../scripts/build-db/src/ddinter';
import { buildWorker } from './build-pages';
import { verifyPagesFiles } from './check-dist';

// Only the audited DDInter snapshot may enter this noncommercial Pages distribution.
const pinnedInputs = '28def02e8f576796adda4736881b98a80e8e195e95c799053ec445adbc8950fa';
const root = resolve(import.meta.dirname, '..');
const version = 'pages-ddinter@1';
const inputs = await Promise.all(ddinterPaths.map(path => readFile(path)));
const files = inputs.map((data, i) => ({ path: basename(ddinterPaths[i]!), bytes: data.length, sha256: sha256Hex(data) }));
equal(sha256Hex(Buffer.from(files.map(file => file.sha256).join(':'))), pinnedInputs, 'DDInter 输入已变化，请重新核对来源与许可');
const databaseVersion = databaseVersionFor(files, version);
const SQL = await initSqlJs();
const db = new SQL.Database();
createSchema(db);
db.run('BEGIN');
const rawCount = insertDDInter(db, new Map(), inputs);
for (const [key, value] of Object.entries({ schema_version: SCHEMA_VERSION, database_version: databaseVersion,
  cleaning_script_version: version, source: 'DDInter 2.0', license: 'CC BY-NC-SA 4.0' })) {
  db.run('INSERT INTO metadata (key, value) VALUES (?, ?)', [key, value]);
}
db.run('COMMIT');
const bytes = db.export();
db.close();
const gzip = gzipDatabase(bytes);
assertGzBudget(gzip.length);
const verify = new SQL.Database(gunzipSync(gzip));
const rows = (sql: string) => verify.exec(sql)[0]?.values ?? [];
deepStrictEqual(rows('PRAGMA integrity_check'), [['ok']]);
deepStrictEqual(rows('PRAGMA foreign_key_check'), []);
for (const [table, count] of [['drugs', 1939], ['interactions', 160235]] as const) {
  deepStrictEqual(rows(`SELECT source, count(*), count(evidence_text) FROM ${table} GROUP BY source`), [['DDINTER', count, 0]]);
}
const severities = Object.fromEntries(rows('SELECT severity, count(*) FROM interactions GROUP BY severity') as [string, number][]);
verify.close();
const manifest = {
  distribution: 'NONCOMMERCIAL_DDINTER_ONLY', schemaVersion: SCHEMA_VERSION, databaseVersion,
  cleaningScriptVersion: version, builtAt: new Date().toISOString(), indexes: REQUIRED_INDEXES,
  source: 'DDInter 2.0 · 中南大学湘雅药学院', url: 'https://ddinter2.scbdd.com/', terms: 'https://ddinter2.scbdd.com/terms/',
  license: 'CC BY-NC-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
  modifications: '从八份 DDInter CSV 提取药名、编号与关系等级，规范化、去重、索引、转换为 SQLite 并压缩；改编数据沿用原许可。',
  limitations: '来源不保证完整性或准确性；无 iDISK 补充剂库。未查到不代表安全。',
  publishedOrDownloadedAt: null, inputs: files,
  counts: { drugs: 1939, interactions: 160235, duplicates: rawCount - 160235, severities },
  outputs: { db: { bytes: bytes.length, sha256: sha256Hex(bytes) }, gz: { bytes: gzip.length, sha256: sha256Hex(gzip) } },
};

// Never copy public/ recursively: local development places the mixed database there.
const parent = resolve(root, '..', '..', 'dist', 'noncommercial');
await mkdir(parent, { recursive: true });
const out = await mkdtemp(join(parent, 'pages-'));
await build({ root, publicDir: false, define: { __PUBLIC_DATABASE_VERSION__: JSON.stringify(databaseVersion) },
  build: { outDir: out, emptyOutDir: false, license: { fileName: 'licenses.txt' } } });
await buildWorker(out);
const assets = join(out, 'assets');
await mkdir(join(out, 'icons'));
for (const file of ['_headers', 'manifest.webmanifest', 'robots.txt', 'sitemap.xml', 'medicine-kit.svg',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png']) {
  await copyFile(join(root, 'public', file), join(out, file));
}
const sqlDir = dirname(createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.js'));
for (const file of ['sql-wasm.js', 'sql-wasm.wasm']) await copyFile(join(sqlDir, file), join(assets, file));
const notices = await Promise.all([join(out, 'licenses.txt'), join(sqlDir, '../LICENSE'),
  join(root, 'node_modules/@fontsource-variable/geist/LICENSE'), join(root, 'node_modules/hono/LICENSE')].map(path => readFile(path, 'utf8')));
await writeFile(join(out, 'licenses.txt'), notices.join('\n\n'));
await writeFile(join(assets, 'takepill.manifest.json'), JSON.stringify(manifest, null, 2));
await writeFile(join(assets, 'takepill.db.gz'), gzip, { flag: 'wx' });
await verifyPagesFiles(out);
const packed = await readFile(join(assets, 'takepill.db.gz'));
equal(sha256Hex(packed), manifest.outputs.gz.sha256);
equal(sha256Hex(gunzipSync(packed)), manifest.outputs.db.sha256);
const reader = await openDatabase({ loadDrugDatabase: async () => gunzipSync(packed), readConfig: async () => undefined,
  writeConfig: async () => { throw Error('只读'); }, deleteConfig: async () => { throw Error('只读'); } }, async () => SQL);
equal(reader.getMetadata?.()?.databaseVersion, databaseVersion);
for (const [id, risk] of [['cold-overlap', 'HIGH'], ['statin-red-yeast', 'UNKNOWN'], ['unknown-herb', 'UNKNOWN']] as const) {
  const { state } = runDemoScenario(id, reader);
  ok(state.status === 'COMPLETE');
  equal(state.analysis.report.overallRisk, risk);
}
equal(runDemoScenario('stop-medication', null).state.status, 'BLOCKED');
const supplement = analyzeCabinetAudit({ profileId: DEMO_PROFILE.id, profile: DEMO_PROFILE, cabinet: [...publicSupplementExample.items] }, reader);
equal(supplement.report.overallRisk, 'MODERATE');
// The CSV header is line 1; the older local snapshot used record numbers instead.
ok(supplement.evidence.items.some(item => item.source === 'DDINTER' && item.sourceReference === 'B:1383'));
reader.close();
for (const file of await readdir(out, { recursive: true, withFileTypes: true })) {
  ok(!file.isSymbolicLink());
  if (!file.isFile()) continue;
  const path = join(file.parentPath, file.name);
  if (/\.(?:gz|db|sqlite|csv|zip|map)$/i.test(file.name)) equal(path, join(assets, 'takepill.db.gz'));
  if (/\.(js|html|json|txt|css|svg)$/.test(file.name)) {
    const text = await readFile(path, 'utf8');
    ok(!/虚构验收甲|虚构验收乙|BEGIN (?:RSA )?PRIVATE KEY|\bsk-[a-zA-Z0-9_-]{30,}|[A-Z]:[\\/]Projects[\\/]/i.test(text), `请核对 ${file.name} 中的非公开内容`);
  }
}
console.log({ verifiedOutput: out, databaseVersion, counts: manifest.counts, sha256: manifest.outputs.gz.sha256 });
