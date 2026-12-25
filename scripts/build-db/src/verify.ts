import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';
import { DEFAULT_OUTPUT, LOCAL_WARNING, PUBLIC_NONCOMMERCIAL_NOTICE, readBundle, REQUIRED_INDEXES, ROOT, SCHEMA_VERSION, sha256Hex, verifyWebCopy } from './artifacts';

export interface VerifyOptions {
  readonly dbPath?: string;
  readonly webGzPath?: string;
  readonly requireWebCopy?: boolean;
  readonly verifyInputs?: boolean;
  readonly verifyRawDb?: boolean;
}

export interface VerifySummary {
  readonly dbPath: string;
  readonly databaseVersion: string;
  readonly schemaVersion: string;
  readonly bytes: number;
  readonly gzBytes: number;
  readonly drugs: number;
  readonly interactions: number;
  readonly webCopyVerified: boolean;
  readonly inputsVerified: boolean;
  readonly warnings: string[];
}

function normalize(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/[\s_]+/g, ' ');
}

export async function verifyDatabaseArtifacts(options: VerifyOptions = {}): Promise<VerifySummary> {
  const dbPath = resolve(options.dbPath ?? DEFAULT_OUTPUT);
  const shouldCheckWebCopy = options.webGzPath !== undefined || options.requireWebCopy === true || dbPath === resolve(DEFAULT_OUTPUT);
  const webGzPath = resolve(options.webGzPath ?? resolve(ROOT, 'apps/web-edge/public/assets/takepill.db.gz'));
  const { manifest, gz: gzBytes, bytes: dbBytes } = await readBundle(dbPath);
  if (options.verifyRawDb ?? true) {
    equal(sha256Hex(await readFile(dbPath)), manifest.outputs.db.sha256, 'takepill.db SHA-256 与 manifest 不一致');
  }
  const webCopyVerified = shouldCheckWebCopy
    ? await verifyWebCopy(webGzPath, gzBytes, options.requireWebCopy ?? false)
    : false;
  const hasIdisk = manifest.sources.some((source) => source.id === 'IDISK');
  const warnings = [hasIdisk ? LOCAL_WARNING : PUBLIC_NONCOMMERCIAL_NOTICE];
  if (manifest.manifestVersion === 1) warnings.push('旧版日期来自 mtime，两个来源发布日期/下载日期均未知；旧版行号非精确物理行号。');
  else for (const source of manifest.sources) if (!source.publishedOrDownloadedAt) warnings.push(source.id + ' 来源日期未知');
  const inputsVerified = options.verifyInputs ?? true;
  if (inputsVerified) {
    // parseManifest validated the exact, ordered list of allowed input paths.
    for (const file of manifest.sources.flatMap((source) => source.inputFiles)) {
      const input = await readFile(resolve(ROOT, file.path));
      equal(input.length, file.bytes, file.path + ' 输入大小不匹配');
      equal(sha256Hex(input), file.sha256, file.path + ' 输入 SHA-256 不匹配');
    }
  } else warnings.push('未核验原始 CSV');
  const SQL = await initSqlJs();
  const db = new SQL.Database(dbBytes);
  try {
    deepStrictEqual(db.exec('PRAGMA integrity_check')[0]?.values, [['ok']], 'SQLite 完整性检查失败');
    equal(db.exec('PRAGMA foreign_key_check').length, 0, 'SQLite 外键损坏');
    const tables = new Set(
      (db.exec("SELECT name FROM sqlite_master WHERE type='table'")[0]?.values ?? []).map((row) => String(row[0])),
    );
    for (const [table, columns] of Object.entries({
      drugs: 'id source source_id name normalized_name evidence_text',
      interactions: 'id drug_a_id drug_b_id severity source relation source_record evidence_text',
      metadata: 'key value',
    })) {
      ok(tables.has(table), '缺少数据表 ' + table);
      deepStrictEqual(db.exec('PRAGMA table_info(' + table + ')')[0]?.values.map((row) => row[1]), columns.split(' '), table + ' 列不匹配');
    }
    const keys = ['normalized_name', 'source source_id', 'drug_a_id drug_b_id', 'drug_b_id drug_a_id', 'severity'];
    for (const [i, index] of REQUIRED_INDEXES.entries()) {
      deepStrictEqual(db.exec('PRAGMA index_info(' + index + ')')[0]?.values.map((row) => row[2]), keys[i].split(' '), '索引错误 ' + index);
    }

    const meta = new Map<string, string>(
      (db.exec('SELECT key, value FROM metadata')[0]?.values ?? []).map((row) => [String(row[0]), String(row[1])]),
    );
    equal(meta.get('schema_version'), SCHEMA_VERSION, 'SQLite metadata schema_version 不匹配');
    equal(meta.get('database_version'), manifest.databaseVersion, 'SQLite metadata database_version 与 manifest 不一致');

    equal(meta.get('cleaning_script_version'), manifest.cleaningScriptVersion);
    equal(meta.get('sources_json'), JSON.stringify(manifest.sources.map(({ id, name, version, license }) => ({ id, name, version, license }))));
    if (manifest.manifestVersion === 1) equal(meta.get('built_at'), manifest.builtAt);
    else equal(meta.get('skipped_records_json'), JSON.stringify(manifest.counts.skippedRecords));

    const count = (table: string): number => Number(db.exec(`SELECT count(*) FROM ${table}`)[0]?.values[0]?.[0] ?? 0);
    const drugs = count('drugs');
    const interactions = count('interactions');
    equal(drugs, manifest.counts.drugs, 'drugs 行数与 manifest 不一致');
    equal(interactions, manifest.counts.interactions, 'interactions 行数与 manifest 不一致');

    for (const [table, key, expected] of [
      ['drugs', 'source', manifest.counts.sourceDrugCounts],
      ['interactions', 'source', manifest.counts.sourceInteractionCounts],
      ['interactions', 'severity', manifest.counts.severityCounts],
    ] as const) {
      const rows = db.exec('SELECT ' + key + ', count(*) FROM ' + table + ' GROUP BY ' + key)[0]?.values ?? [];
      deepStrictEqual(Object.fromEntries(rows), expected, table + ' ' + key + ' 分组计数错误');
    }
    equal(db.exec("SELECT 1 FROM interactions WHERE relation <> 'interacts_with' OR trim(source_record) = '' LIMIT 1").length, 0, '关系或来源无效');
    equal(db.exec('SELECT 1 FROM interactions GROUP BY drug_a_id, drug_b_id, source, severity HAVING count(*) > 1 LIMIT 1').length, 0, '存在重复关系');

    const findDrugIds = (name: string) =>
      (db.exec('SELECT id, source_id FROM drugs WHERE normalized_name = ?', [normalize(name)])[0]?.values ?? [])
        .map((row) => ({ id: Number(row[0]), sourceId: String(row[1]) }));

    for (const [name, expectedSourceId] of [
      ['acetaminophen', 'DDInter14'],
      ['warfarin', 'DDInter1951'],
      ['clarithromycin', 'DDInter393'],
      ['levothyroxine', 'DDInter1064'],
      ['calcium carbonate', 'DDInter271'],
      ...(hasIdisk ? ([['red yeast rice', 'DSI007133'], ['D000070', 'D000070']] as const) : []),
    ] as const) {
      const matches = findDrugIds(name);
      ok(matches.some((row) => row.sourceId === expectedSourceId), `关键成分 ${name} 未映射到 ${expectedSourceId}`);
    }

    const queryPair = (aId: number, bId: number) => {
      const [low, high] = aId < bId ? [aId, bId] : [bId, aId];
      return (db.exec('SELECT severity, source, relation FROM interactions WHERE drug_a_id = ? AND drug_b_id = ?', [low, high])[0]?.values ?? [])
        .map((row) => ({ severity: String(row[0]), source: String(row[1]), relation: String(row[2]) }));
    };

    const warfarin = findDrugIds('warfarin')[0]!;
    const clarithromycin = findDrugIds('clarithromycin')[0]!;
    const forward = queryPair(warfarin.id, clarithromycin.id);
    const reverse = queryPair(clarithromycin.id, warfarin.id);
    ok(forward.some((row) => row.source === 'DDINTER' && row.severity === 'MAJOR'), '华法林+克拉霉素未返回 MAJOR');
    deepStrictEqual(forward, reverse, '双向查询结果不一致');

    const levothyroxine = findDrugIds('levothyroxine')[0]!;
    const calcium = findDrugIds('calcium carbonate')[0]!;
    ok(queryPair(levothyroxine.id, calcium.id).some((row) => row.source === 'DDINTER' && row.severity === 'MODERATE'), '左甲状腺素+碳酸钙未返回 MODERATE');

    if (hasIdisk) {
      const redYeast = findDrugIds('red yeast rice').find((row) => row.sourceId === 'DSI007133')!;
      const statinClass = findDrugIds('D000070')[0]!;
      ok(queryPair(redYeast.id, statinClass.id).some((row) => row.source === 'IDISK' && row.severity === 'UNKNOWN'), '红曲米+他汀类未返回 iDISK UNKNOWN');
    } else {
      equal(Number(db.exec("SELECT count(*) FROM drugs WHERE source LIKE 'IDISK%'")[0]?.values[0]?.[0] ?? 0), 0, '公共版药库不得包含 iDISK 药物');
      equal(Number(db.exec("SELECT count(*) FROM interactions WHERE source = 'IDISK'")[0]?.values[0]?.[0] ?? 0), 0, '公共版药库不得包含 iDISK 相互作用');
    }

    const unorderedCount = Number(db.exec('SELECT count(*) FROM interactions WHERE drug_a_id >= drug_b_id')[0]?.values[0]?.[0] ?? 0);
    equal(unorderedCount, 0, 'interactions 表存在 drug_a_id >= drug_b_id 的无序记录');

    equal(findDrugIds('').length, 0, '空查询应返回空结果');
    equal(findDrugIds('___nonexistent_takepill_herb___').length, 0, '未知成分应返回空结果');

    if (tables.has('drug_aliases')) {
      const dangling = Number(
        db.exec('SELECT count(*) FROM drug_aliases a WHERE NOT EXISTS (SELECT 1 FROM drugs d WHERE d.normalized_name = a.canonical_inn)')[0]?.values[0]?.[0] ?? 0,
      );
      equal(dangling, 0, 'drug_aliases 存在未命中 drugs.normalized_name 的悬空映射');
    }

    return {
      dbPath,
      databaseVersion: manifest.databaseVersion,
      schemaVersion: manifest.schemaVersion,
      bytes: dbBytes.byteLength,
      gzBytes: gzBytes.byteLength,
      drugs,
      interactions,
      webCopyVerified,
      inputsVerified,
      warnings,
    };
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const summary = await verifyDatabaseArtifacts({
    dbPath: process.argv[2] ?? DEFAULT_OUTPUT,
    ...(process.argv[3] ? { webGzPath: process.argv[3] } : {}),
  });
  console.log(JSON.stringify(summary, null, 2));
}
