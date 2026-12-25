import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { Database } from 'sql.js';
import { CN_DRUG_ALIASES, stripSaltAndDosageForm } from '../../../packages/core/src/engine/cn-drug-dictionary';
import { ROOT } from './artifacts';

const KG_DATA_DIR = join(ROOT, 'data/chinese-medical-kg/data');
const NMPA_DOMESTIC_XLSX = join(KG_DATA_DIR, '国家药品编码本位码信息（国产药品）.xlsx');
const NMPA_IMPORTED_XLSX = join(KG_DATA_DIR, '国家药品编码本位码信息（进口药品）.xlsx');
const TTD_SYNONYMS_TXT = join(KG_DATA_DIR, 'ttd/P1-04-Drug_synonyms.txt');

export interface AliasBuildStats {
  readonly total: number;
  readonly curated: number;
  readonly nmpa: number;
  readonly ttd: number;
  readonly kgPresent: boolean;
}

function normalize(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/[\s_]+/g, ' ');
}

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

/**
 * Minimal pure-Node ZIP entry reader (supports stored + deflate entries via node:zlib).
 * Avoids adding any external xlsx dependency to scripts/build-db.
 */
function readZipEntry(zipBuffer: Buffer, entryName: string): Buffer | null {
  // Find End of Central Directory (EOCD) record near end of file
  const minOffset = Math.max(0, zipBuffer.length - 65_557);
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= minOffset; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return null;
  const cdCount = zipBuffer.readUInt16LE(eocdOffset + 10);
  let offset = zipBuffer.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < cdCount; i += 1) {
    if (zipBuffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = zipBuffer.readUInt16LE(offset + 10);
    const compSize = zipBuffer.readUInt32LE(offset + 20);
    const nameLen = zipBuffer.readUInt16LE(offset + 28);
    const extraLen = zipBuffer.readUInt16LE(offset + 30);
    const commentLen = zipBuffer.readUInt16LE(offset + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(offset + 42);
    const name = zipBuffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    if (name === entryName) {
      const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const compressed = zipBuffer.subarray(dataStart, dataStart + compSize);
      if (method === 0) return compressed;
      if (method === 8) return inflateRawSync(compressed);
      return null;
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function extractProductNamesFromXlsx(zipBuffer: Buffer): string[] {
  const ssBuf = readZipEntry(zipBuffer, 'xl/sharedStrings.xml');
  const sheetBuf = readZipEntry(zipBuffer, 'xl/worksheets/sheet1.xml');
  if (!sheetBuf) return [];
  const sharedStrings: string[] = [];
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    const siRegex = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
    const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let m: RegExpExecArray | null;
    while ((m = siRegex.exec(ssXml)) !== null) {
      const inner = m[1]!;
      let combined = '';
      tRegex.lastIndex = 0;
      let tm: RegExpExecArray | null;
      while ((tm = tRegex.exec(inner)) !== null) {
        combined += decodeXmlEntities(tm[1]!);
      }
      sharedStrings.push(combined);
    }
  }
  const sheetXml = sheetBuf.toString('utf8');
  const names = new Set<string>();
  // Match column C cells (e.g. r="C3" ...), skipping header rows 1 and 2
  const cellRegex = /<c\b[^>]*\br="C([3-9]|\d{2,})"([^>]*)>([\s\S]*?)<\/c>/g;
  let cm: RegExpExecArray | null;
  while ((cm = cellRegex.exec(sheetXml)) !== null) {
    const attrs = cm[2]!;
    const body = cm[3]!;
    let value = '';
    if (/\bt="s"/.test(attrs)) {
      const vm = /<v>(\d+)<\/v>/.exec(body);
      if (vm) value = sharedStrings[Number(vm[1])] ?? '';
    } else {
      const tm = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/.exec(body);
      if (tm) value = decodeXmlEntities(tm[1]!);
    }
    const cleaned = value.trim();
    if (cleaned.length >= 2 && cleaned.length <= 40) names.add(cleaned);
  }
  return [...names];
}

function isCleanTtdSynonym(syn: string): boolean {
  if (syn.length < 3 || syn.length > 36) return false;
  if (/^\d[\d\s-]*$/.test(syn)) return false; // CAS / numeric IDs
  if (/^(?:chembl|db\d|nsc|cid|pubchem|drugbank|unii|kegg|cpd|lilly|ro|pf|bms|gsk|azd|abt|mk|ly|jnj|wy|sq|sc|sr|uk|cp|pd|sb|rg|ru|skf|ah|bay|hoe|kw|tak|opc|ym|fk|cs|k-?\d|d\d)/i.test(syn) && /[\d-]/.test(syn)) {
    return false;
  }
  if (/[\[\]{}<>;\\|]/.test(syn)) return false;
  if (/^[a-z0-9-]+$/i.test(syn) && /\d{3,}/.test(syn)) return false;
  // Require at least 3 ASCII letters
  const letters = syn.match(/[a-z]/gi);
  return Boolean(letters && letters.length >= 3);
}

/**
 * Populates the optional drug_aliases SQLite table strictly cross-validated
 * against drugs.normalized_name in the freshly built database.
 * Priority: CURATED > NMPA_MIT > TTD_MIT. Zero dangling canonical targets.
 */
export async function insertDrugAliases(db: Database): Promise<AliasBuildStats> {
  const validDrugs = new Set<string>(
    (db.exec('SELECT DISTINCT normalized_name FROM drugs')[0]?.values ?? []).map((row) => String(row[0])),
  );
  const aliases = new Map<string, { canonical: string; source: 'CURATED' | 'NMPA_MIT' | 'TTD_MIT' }>();
  const addAlias = (aliasRaw: string, canonicalRaw: string, source: 'CURATED' | 'NMPA_MIT' | 'TTD_MIT') => {
    const alias = normalize(aliasRaw);
    const canonical = normalize(canonicalRaw);
    if (!alias || !canonical || alias.length > 48) return;
    if (!validDrugs.has(canonical)) return;
    // Skip redundant identity rows already directly indexed in drugs.normalized_name
    if (source !== 'CURATED' && (alias === canonical || validDrugs.has(alias))) return;
    if (!aliases.has(alias)) aliases.set(alias, { canonical, source });
  };

  // 1. Curated 399 Chinese/brand/USAN→WHO aliases (highest precedence)
  for (const [alias, canonical] of Object.entries(CN_DRUG_ALIASES)) {
    addAlias(alias, canonical, 'CURATED');
  }
  const curatedCount = aliases.size;

  const kgPresent = existsSync(NMPA_DOMESTIC_XLSX) || existsSync(NMPA_IMPORTED_XLSX) || existsSync(TTD_SYNONYMS_TXT);
  let nmpaCount = 0;
  let ttdCount = 0;

  // 2. MIT hint-lab/chinese-medical-kg NMPA approved drug names (domestic + imported)
  for (const xlsxPath of [NMPA_DOMESTIC_XLSX, NMPA_IMPORTED_XLSX]) {
    if (!existsSync(xlsxPath)) continue;
    const before = aliases.size;
    const buffer = await readFile(xlsxPath);
    const productNames = extractProductNamesFromXlsx(buffer);
    for (const productName of productNames) {
      const normalizedProduct = normalize(productName);
      // Skip compound formulations that mix multiple ingredients (avoid hiding a second active!)
      if (normalizedProduct.includes('复方') || normalizedProduct.includes('氨酚') || normalizedProduct.includes('酚麻')) continue;
      const direct = CN_DRUG_ALIASES[normalizedProduct];
      if (direct) {
        addAlias(normalizedProduct, direct, 'NMPA_MIT');
        continue;
      }
      const stripped = stripSaltAndDosageForm(normalizedProduct);
      if (!stripped) continue;
      const mapped = CN_DRUG_ALIASES[stripped];
      if (mapped) {
        addAlias(normalizedProduct, mapped, 'NMPA_MIT');
        addAlias(stripped, mapped, 'NMPA_MIT');
      }
    }
    nmpaCount += aliases.size - before;
  }

  // 3. MIT hint-lab/chinese-medical-kg TTD English drug synonyms & global brand names
  if (existsSync(TTD_SYNONYMS_TXT)) {
    const before = aliases.size;
    const text = await readFile(TTD_SYNONYMS_TXT, 'utf8');
    let currentCanonical: string | null = null;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      const tag = parts[1]!;
      const value = parts.slice(2).join(' ').trim();
      if (tag === 'DRUGNAME') {
        const normName = normalize(value);
        const mappedDirect = validDrugs.has(normName) ? normName : CN_DRUG_ALIASES[normName];
        if (mappedDirect && validDrugs.has(mappedDirect)) {
          currentCanonical = mappedDirect;
        } else {
          const stripped = stripSaltAndDosageForm(normName);
          const mappedStripped = validDrugs.has(stripped) ? stripped : CN_DRUG_ALIASES[stripped];
          currentCanonical = mappedStripped && validDrugs.has(mappedStripped) ? mappedStripped : null;
        }
      } else if (tag === 'SYNONYMS' && currentCanonical && isCleanTtdSynonym(value)) {
        addAlias(value, currentCanonical, 'TTD_MIT');
      }
    }
    ttdCount = aliases.size - before;
  }

  const stmt = db.prepare('INSERT OR REPLACE INTO drug_aliases (alias, canonical_inn, source) VALUES (?, ?, ?)');
  try {
    for (const [alias, { canonical, source }] of aliases.entries()) {
      stmt.run([alias, canonical, source]);
    }
  } finally {
    stmt.free();
  }

  return { total: aliases.size, curated: curatedCount, nmpa: nmpaCount, ttd: ttdCount, kgPresent };
}
