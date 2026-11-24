import initSqlJs from 'sql.js';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const output = process.argv[2] ?? resolve(root, 'packages/core/assets/pillclear.db');
const SQL = await initSqlJs({ locateFile: (file) => resolve(root, 'node_modules/.pnpm/sql.js@1.13.0/node_modules/sql.js/dist', file) });
const bytes = await readFile(output);
const db = new SQL.Database(bytes);
const count = (table: string): number => Number(db.exec(`SELECT count(*) AS count FROM ${table}`)[0]?.values[0]?.[0] ?? 0);
const names = db.exec("SELECT id, name FROM drugs WHERE source = 'DDINTER' ORDER BY id LIMIT 2")[0]?.values ?? [];
const pair = names.length >= 2 ? db.exec('SELECT count(*) FROM interactions WHERE drug_a_id = ? AND drug_b_id = ?', [names[0]?.[0], names[1]?.[0]])[0]?.values[0]?.[0] : 0;
console.log(JSON.stringify({ output, bytes: bytes.byteLength, drugs: count('drugs'), interactions: count('interactions'), samplePairRows: Number(pair ?? 0) }, null, 2));
db.close();
