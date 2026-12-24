import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { decodeDrugDatabase } from '@takepill/core';
import { z } from 'zod';
import type { DesktopDrugDbPayload } from '../shared/ipc';

const LEGACY_V1_MANIFEST_DIGEST = '16972a66c5424719db95d48a5e318872822366ad5c59c9a46b8f2056dbafb8f4';
const MAX_DECOMPRESSED_DB_BYTES = 128 * 1024 * 1024;
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d] as const;

const ManifestOutputSchema = z.object({
  path: z.string().optional(),
  bytes: z.number().int().positive().optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
});

const ManifestSourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  license: z.string(),
  commercialUseAllowed: z.boolean(),
});

const DesktopManifestSchema = z.object({
  manifestVersion: z.number().int().min(1),
  manifestSha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  distribution: z.string().optional(),
  schemaVersion: z.string(),
  databaseVersion: z.string(),
  sources: z.array(ManifestSourceSchema),
  outputs: z.object({
    db: ManifestOutputSchema.optional(),
    gz: ManifestOutputSchema.optional(),
  }),
});

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function loadVerifiedDesktopDrugDatabase(assetDir: string): Promise<DesktopDrugDbPayload> {
  const manifestPath = resolve(assetDir, 'takepill.manifest.json');
  const gzPath = resolve(assetDir, 'takepill.db.gz');

  const rawManifestText = await readFile(manifestPath, 'utf8');
  const rawManifestJson = JSON.parse(rawManifestText) as unknown;
  if (!rawManifestJson || typeof rawManifestJson !== 'object' || Array.isArray(rawManifestJson)) {
    throw new Error('桌面端药库清单根节点必须是 JSON 对象。');
  }
  const rawManifestObj = rawManifestJson as Record<string, unknown>;
  const manifest = DesktopManifestSchema.parse(rawManifestObj);

  if (manifest.manifestVersion === 1) {
    const actualManifestDigest = sha256Hex(Buffer.from(JSON.stringify(rawManifestObj), 'utf8'));
    if (actualManifestDigest.toLowerCase() !== LEGACY_V1_MANIFEST_DIGEST) {
      throw new Error('旧版药库清单完整性校验失败，已拒绝加载。');
    }
  } else {
    if (!manifest.manifestSha256) {
      throw new Error('药库清单缺少 manifestSha256，已拒绝加载。');
    }
    const { manifestSha256: _ignored, ...payloadWithoutDigest } = rawManifestObj;
    const actualManifestDigest = sha256Hex(Buffer.from(JSON.stringify(payloadWithoutDigest), 'utf8'));
    if (actualManifestDigest.toLowerCase() !== manifest.manifestSha256.toLowerCase()) {
      throw new Error('药库清单 manifestSha256 校验和不匹配，已拒绝加载。');
    }
  }

  const expectedGz = manifest.outputs.gz;
  if (!expectedGz) {
    throw new Error('药库清单缺少 gzip 产物校验信息，已拒绝加载。');
  }

  const rawGzBytes = new Uint8Array(await readFile(gzPath));
  const actualGzSha = sha256Hex(rawGzBytes);
  if (actualGzSha.toLowerCase() !== expectedGz.sha256.toLowerCase()) {
    throw new Error('本地药库 takepill.db.gz SHA-256 校验和不匹配，文件可能已损坏或被篡改。');
  }
  if (expectedGz.bytes !== undefined && rawGzBytes.byteLength !== expectedGz.bytes) {
    throw new Error('本地药库 takepill.db.gz 文件大小不匹配。');
  }

  const expectedDb = manifest.outputs.db;
  const maxOutputLength = expectedDb?.bytes !== undefined
    ? Math.min(expectedDb.bytes, MAX_DECOMPRESSED_DB_BYTES)
    : MAX_DECOMPRESSED_DB_BYTES;

  const sqliteBytes = await decodeDrugDatabase(
    rawGzBytes,
    (compressed) => new Uint8Array(gunzipSync(compressed, { maxOutputLength })),
  );

  if (expectedDb) {
    if (expectedDb.bytes !== undefined && sqliteBytes.byteLength !== expectedDb.bytes) {
      throw new Error('解压后药库大小与清单不匹配。');
    }
    const actualDbSha = sha256Hex(sqliteBytes);
    if (actualDbSha.toLowerCase() !== expectedDb.sha256.toLowerCase()) {
      throw new Error('解压后药库 SHA-256 与清单不匹配。');
    }
  }

  const warnings: string[] = [];
  if (manifest.manifestVersion === 1) {
    warnings.push('当前使用旧版清单（manifestVersion=1），上游来源日期仍待核实。');
  }
  if (manifest.sources.some((source) => !source.commercialUseAllowed)) {
    warnings.push('本地药库含非商业/第三方受限来源，仅限本机自用，不得再分发。');
  }

  return {
    sqliteBytes,
    databaseVersion: manifest.databaseVersion,
    schemaVersion: manifest.schemaVersion,
    distribution: manifest.distribution ?? 'LOCAL_ONLY',
    warnings,
  };
}

export async function loadDesktopSqlWasm(assetDir: string): Promise<Uint8Array> {
  const wasmPath = resolve(assetDir, 'sql-wasm.wasm');
  const bytes = new Uint8Array(await readFile(wasmPath));
  if (
    bytes.byteLength < 4
    || WASM_MAGIC.some((expected, idx) => bytes[idx] !== expected)
  ) {
    throw new Error('sql-wasm.wasm 文件头无效，已拒绝加载。');
  }
  return bytes;
}
