import { describe, expect, it } from 'vitest';
import { gunzipSync, gzipSync } from 'node:zlib';
import { assertGzBudget, GZIP_LEVEL, gzipDatabase, MAX_GZ_BYTES } from '../src/index';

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
