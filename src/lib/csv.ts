/**
 * Minimal RFC 4180 CSV helpers for browser import/export.
 * Supports quoted fields, embedded newlines, UTF-8 BOM, and Excel-style CSV.
 */

const BOM = '\uFEFF';

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Parse a CSV string into rows of string cells (including header). */
export function parseCsv(text: string): string[][] {
  const input = stripBom(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let i = 0;
  let inQuotes = false;

  const pushCell = () => {
    row.push(cell);
    cell = '';
  };
  const pushRow = () => {
    // Ignore a trailing empty line after the final newline.
    if (row.length === 1 && row[0] === '' && rows.length > 0) {
      row = [];
      return;
    }
    rows.push(row);
    row = [];
  };

  while (i < input.length) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      pushCell();
      i += 1;
      continue;
    }
    if (ch === '\r') {
      pushCell();
      pushRow();
      i += 1;
      if (input[i] === '\n') i += 1;
      continue;
    }
    if (ch === '\n') {
      pushCell();
      pushRow();
      i += 1;
      continue;
    }
    cell += ch;
    i += 1;
  }

  if (inQuotes) {
    throw new Error('CSV has an unclosed quoted field.');
  }
  if (cell.length > 0 || row.length > 0) {
    pushCell();
    pushRow();
  }
  return rows;
}

/** Escape and join cells as a single CSV line (no trailing newline). */
export function stringifyCsvRow(cells: readonly string[]): string {
  return cells.map(escapeCsvCell).join(',');
}

export function stringifyCsv(rows: readonly (readonly string[])[], options?: { bom?: boolean }): string {
  const body = rows.map((row) => stringifyCsvRow(row)).join('\r\n');
  return (options?.bom === false ? '' : BOM) + body + (rows.length ? '\r\n' : '');
}

export function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Prefix spreadsheet formula-like values so Excel/Sheets do not execute them on open.
 * Applies to leading = + - @ and tab/CR for untrusted text.
 * Does not alter bare signed integers (for example ordinalWeek -1) — call sites that
 * export free text should use this; numeric exporters should write numbers directly.
 */
export function neutralizeSpreadsheetFormula(value: string): string {
  if (!value) return value;
  // Bare integers (including negatives) are not treated as formulas.
  if (/^-?\d+$/.test(value)) return value;
  const first = value[0];
  if (first === '=' || first === '+' || first === '-' || first === '@' || first === '\t' || first === '\r') {
    return `'${value}`;
  }
  return value;
}

export interface RowsToObjectsResult {
  headers: string[];
  records: Record<string, string>[];
  /** 1-based file line numbers with a column count that does not match the header. */
  malformedRowNumbers: number[];
}

/**
 * Map CSV rows to objects. Rows whose cell count differs from the header are reported
 * in malformedRowNumbers and omitted from records (no silent pad/truncate).
 */
export function rowsToObjects(rows: string[][]): RowsToObjectsResult {
  if (rows.length === 0) return { headers: [], records: [], malformedRowNumbers: [] };
  const headers = rows[0]!.map((header) => header.trim());
  const expected = headers.length;
  const records: Record<string, string>[] = [];
  const malformedRowNumbers: number[] = [];

  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index]!;
    const lineNumber = index + 1;
    const empty = row.every((value) => !String(value).trim());
    if (empty) continue;
    if (row.length !== expected) {
      malformedRowNumbers.push(lineNumber);
      continue;
    }
    const record: Record<string, string> = {};
    for (let col = 0; col < headers.length; col += 1) {
      const key = headers[col]!;
      if (!key) continue;
      record[key] = row[col] ?? '';
    }
    records.push(record);
  }
  return { headers, records, malformedRowNumbers };
}
