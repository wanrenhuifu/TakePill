import { describe, expect, it } from 'vitest';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  assertGzBudget,
  buildDatabase,
  buildPublicDatabase,
  parseManifest,
  resolvePreferredDbPath,
  sha256Hex,
  upgradePublicWithIdisk,
  validateDates,
  DEFAULT_OUTPUT,
  GZIP_LEVEL,
  gzipDatabase,
  manifestPathFor,
  MAX_GZ_BYTES,
  SCHEMA_VERSION,
} from '../src/index';
import { verifyDatabaseArtifacts } from '../src/verify';
import { parseCsvRecords } from '../src/csv';

describe('isolated build', () => {
  it('validates dates, rejects empty or malformed input and tracks physical lines', () => {
    const builtAt = '2026-01-01T00:00:00.000Z';
    expect(() => validateDates(builtAt, [null, '2025-03-01'])).not.toThrow();
    expect(() => validateDates(builtAt, ['2025-02-29'])).toThrow();
    expect(() => validateDates(builtAt, ['2026-02-01'])).toThrow();
    expect(() => validateDates('invalid', [])).toThrow();
    for (const text of ['', 'name\n', 'other\nx', 'name\n"x']) {
      expect(() => parseCsvRecords('sample', ['name'], text)).toThrow();
    }
    expect(parseCsvRecords('sample', ['name'], 'name\r\n"x\ny"\r\nz').map((r) => r.line)).toEqual([2, 4]);
  });

  it('validates v2, rejects tampering even after a checksum refresh and never replaces a prior build', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'takepill-isolated-'));
    const dbPath = join(dir, 'takepill.db');
    try {
      const stats = await buildDatabase(dbPath);
      const raw = await readFile(stats.manifestOutput, 'utf8');
      const manifest = parseManifest(raw, dbPath);
      expect(manifest.distribution).toBe('LOCAL_ONLY');
      expect(manifest.sources.map((s) => s.publishedOrDownloadedAt)).toEqual([
        process.env.TAKEPILL_DDINTER_DATE ?? null, process.env.TAKEPILL_IDISK_DATE ?? null,
      ]);
      expect(manifest.counts.skippedRecords.DUPLICATE_INTERACTIONS).toBeGreaterThan(0);
      await expect(buildDatabase(dbPath)).rejects.toThrow('拒绝覆盖');
      expect(await readFile(stats.manifestOutput, 'utf8')).toBe(raw);
      expect(() => parseManifest(raw.replace('LOCAL_ONLY', 'PUBLIC'), dbPath)).toThrow('SHA-256');
      const { manifestSha256, ...payload } = JSON.parse(raw);
      expect(manifestSha256).toHaveLength(64);
      payload.counts.severityCounts.MAJOR++;
      payload.counts.severityCounts.MINOR--;
      const changed = { ...payload, manifestSha256: sha256Hex(Buffer.from(JSON.stringify(payload))) };
      await writeFile(stats.manifestOutput, JSON.stringify(changed));
      await expect(verifyDatabaseArtifacts({ dbPath, webGzPath: join(dir, 'missing.gz') })).rejects.toThrow('分组计数');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

const sample = new Uint8Array(64 * 1024);
sample.set(new TextEncoder().encode('SQLite format 3\u0000'), 0);
for (let index = 16; index < sample.length; index += 1) sample[index] = index % 251;

describe('gzipDatabase', () => {
  it('emits a gzip container that round-trips to the original SQLite bytes', () => {
    const gz = gzipDatabase(sample);
    expect([gz[0], gz[1]]).toEqual([0x1f, 0x8b]);
    expect(gunzipSync(gz)).toEqual(Buffer.from(sample));
  });

  it('uses zlib level 9 and is smaller than a default/fast compression', () => {
    expect(GZIP_LEVEL).toBe(9);
    const gz = gzipDatabase(sample);
    expect(gz.byteLength).toBeLessThanOrEqual(gzipSync(sample, { level: 1 }).byteLength);
  });

  it('rejects an empty payload', () => {
    expect(() => gzipDatabase(new Uint8Array(0))).toThrow('空数据库');
  });
});

describe('assertGzBudget', () => {
  it('enforces the 10 MiB gzip budget', () => {
    expect(MAX_GZ_BYTES).toBe(10 * 1024 * 1024);
    expect(() => assertGzBudget(0)).toThrow('体积非法');
    expect(() => assertGzBudget(MAX_GZ_BYTES)).toThrow('超出');
    expect(() => assertGzBudget(MAX_GZ_BYTES + 1)).toThrow('超出');
    expect(() => assertGzBudget(MAX_GZ_BYTES - 1)).not.toThrow();
  });
});

describe('verifyDatabaseArtifacts', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const webGzPath = resolve(root, 'apps/web-edge/public/assets/takepill.db.gz');

  it('verifies the built database, manifest, checksums, key mappings and web copy', async () => {
    const preferred = resolvePreferredDbPath();
    const summary = await verifyDatabaseArtifacts({ dbPath: preferred, webGzPath });
    expect(summary.schemaVersion).toBe(SCHEMA_VERSION);
    expect(summary.databaseVersion).toMatch(/^db-v2-/);
    expect(summary.drugs).toBeGreaterThan(1000);
    expect(summary.interactions).toBeGreaterThan(1000);
    expect(summary.gzBytes).toBeLessThan(MAX_GZ_BYTES);
  });

  it('rejects a tampered manifest checksum or web copy mismatch', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'takepill-db-verify-'));
    try {
      const dbCopy = join(tempDir, 'takepill.db');
      const gzCopy = `${dbCopy}.gz`;
      const manifestCopy = manifestPathFor(dbCopy);
      const badWebGz = join(tempDir, 'web-takepill.db.gz');
      await Promise.all([
        cp(DEFAULT_OUTPUT, dbCopy),
        cp(`${DEFAULT_OUTPUT}.gz`, gzCopy),
        cp(manifestPathFor(DEFAULT_OUTPUT), manifestCopy),
        writeFile(badWebGz, gzipSync(Buffer.from('corrupt'))),
      ]);

      await expect(verifyDatabaseArtifacts({ dbPath: dbCopy, webGzPath: badWebGz }))
        .rejects.toThrow('Web 端拷贝');
      await expect(verifyDatabaseArtifacts({ dbPath: dbCopy, webGzPath: badWebGz, requireWebCopy: true }))
        .rejects.toThrow('Web 端拷贝');

      const manifest = JSON.parse(await readFile(manifestCopy, 'utf8')) as { outputs: { db: { sha256: string } } };
      manifest.outputs.db.sha256 = '0'.repeat(64);
      await writeFile(manifestCopy, JSON.stringify(manifest), 'utf8');
      await expect(verifyDatabaseArtifacts({ dbPath: dbCopy })).rejects.toThrow('SHA-256');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('verifies an isolated database copy without checking the repo Web copy unless requested', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'takepill-db-isolated-verify-'));
    try {
      const dbCopy = join(tempDir, 'takepill.db');
      await Promise.all([
        cp(DEFAULT_OUTPUT, dbCopy),
        cp(`${DEFAULT_OUTPUT}.gz`, `${dbCopy}.gz`),
        cp(manifestPathFor(DEFAULT_OUTPUT), manifestPathFor(dbCopy)),
      ]);
      const summary = await verifyDatabaseArtifacts({ dbPath: dbCopy, verifyInputs: false });
      expect(summary.webCopyVerified).toBe(false);
      expect(summary.inputsVerified).toBe(false);
      expect(summary.drugs).toBeGreaterThan(1000);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe('public build and incremental iDISK upgrade', () => {
  it('builds a clean DDInter-only public DB and upgrades it with iDISK without raw DDInter CSVs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'takepill-dual-edition-'));
    const pubDb = join(dir, 'takepill.db');
    const localDb = join(dir, 'takepill.local.db');
    const fullDb = join(dir, 'takepill.full.db');
    try {
      const pubStats = await buildPublicDatabase(pubDb);
      const pubManifest = parseManifest(await readFile(pubStats.manifestOutput, 'utf8'), pubDb);
      expect(pubManifest.distribution).toBe('NONCOMMERCIAL_DDINTER_ONLY');
      expect(pubManifest.sources).toHaveLength(1);
      expect(pubManifest.sources[0]?.id).toBe('DDINTER');
      expect(pubStats.drugs).toBe(1939);
      expect(pubStats.interactions).toBe(160235);

      // Remove raw public .db to prove upgradePublicWithIdisk works from .db.gz + manifest only (fresh GitHub clone).
      await rm(pubDb);
      const upgraded = await upgradePublicWithIdisk({ baseDbPath: pubDb, output: localDb, overwrite: true });
      const upgradedManifest = parseManifest(await readFile(upgraded.manifestOutput, 'utf8'), localDb);
      expect(upgradedManifest.distribution).toBe('LOCAL_ONLY');
      expect(upgradedManifest.sources.map((s) => s.id)).toEqual(['DDINTER', 'IDISK']);
      expect(upgraded.drugs).toBe(10028);
      expect(upgraded.interactions).toBe(160770);

      const full = await buildDatabase(fullDb);
      expect(upgraded.databaseVersion).toBe(full.databaseVersion);
      expect(upgraded.drugs).toBe(full.drugs);
      expect(upgraded.interactions).toBe(full.interactions);
      expect(upgraded.severityCounts).toEqual(full.severityCounts);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
