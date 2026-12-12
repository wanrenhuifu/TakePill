import { readFile } from 'node:fs/promises';

export interface CsvRecord {
  readonly values: readonly string[];
  readonly line: number;
}

export async function readCsvRecords(path: string, expectedHeader: readonly string[]): Promise<readonly CsvRecord[]> {
  return parseCsvRecords(path, expectedHeader, await readFile(path, 'utf8'));
}

export function parseCsvRecords(path: string, expectedHeader: readonly string[], text: string): readonly CsvRecord[] {
  const records: CsvRecord[] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let rowStartLine = 1;
  let line = 1;

  const finishField = () => {
    row.push(field);
    field = '';
  };
  const finishRow = () => {
    finishField();
    if (row.some((value) => value.length > 0)) records.push({ values: row, line: rowStartLine });
    row = [];
    rowStartLine = line + 1;
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inQuotes) {
      if (char === '"' && next === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        field += char;
        if (char === '\n') line += 1;
      }
    } else if (char === '"' && field.length === 0) {
      inQuotes = true;
    } else if (char === ',') {
      finishField();
    } else if (char === '\r') {
      if (next === '\n') index += 1;
      finishRow();
      line += 1;
    } else if (char === '\n') {
      finishRow();
      line += 1;
    } else {
      field += char;
    }
  }
  if (inQuotes) throw new Error(`${path}: CSV 在文件末尾仍处于引号内`);
  if (field.length > 0 || row.length > 0) finishRow();
  const header = records.shift();
  if (!header || header.values.length !== expectedHeader.length || header.values.some((value, index) => value !== expectedHeader[index])) {
    throw new Error(`${path}: 表头不匹配，期望 ${expectedHeader.join(',')}`);
  }
  if (!records.length) throw new Error(`${path}: CSV 不含数据`);
  return records;
}

export function requireColumns(record: CsvRecord, columns: readonly string[], expectedLength: number, path: string): readonly [string, ...string[]] {
  if (record.values.length !== expectedLength || record.values.some((value) => value === undefined)) {
    throw new Error(`${path}:${record.line}: 列数不匹配，得到 ${record.values.length}，期望 ${expectedLength}`);
  }
  return record.values as [string, ...string[]];
}

export function nonBlank(value: string, path: string, record: CsvRecord, field: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${path}:${record.line}: ${field} 不能为空`);
  return trimmed;
}
