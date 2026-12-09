export const MAX_SHEETS = 20;
export const MAX_ROWS = 500;
export const MAX_COLUMNS = 50;
export const CHUNK_ROWS = 100;

/** A sheet as a grid of cell strings (empty string for empty cells). */
export type SheetGrid = { name: string; rows: string[][] };

export type ParsedSheet = {
  name: string;
  columns: string[];
  /** Data rows with their 1-based row number in the original sheet. */
  rows: Array<{ rowNumber: number; cells: string[] }>;
  truncated: boolean;
};

const nonEmpty = (row: string[]) => row.filter(c => c.trim() !== '').length;

/**
 * Detects the header row (first row with at least two non-empty cells, falling back to the first
 * non-empty row), drops fully empty rows and applies the row/column limits.
 */
export const parseSheet = (sheet: SheetGrid): ParsedSheet => {
  const headerIdx = sheet.rows.findIndex(r => nonEmpty(r) >= 2);
  const fallbackIdx = sheet.rows.findIndex(r => nonEmpty(r) >= 1);
  const idx = headerIdx >= 0 ? headerIdx : fallbackIdx;
  if (idx < 0) return { name: sheet.name, columns: [], rows: [], truncated: false };

  const header = sheet.rows[idx]!;
  let width = header.length;
  while (width > 0 && header[width - 1]!.trim() === '') width--;
  const colCount = Math.min(width, MAX_COLUMNS);
  let truncated = width > MAX_COLUMNS;

  const columns = header.slice(0, colCount).map((c, i) => c.trim() || `Column ${i + 1}`);

  const rows: ParsedSheet['rows'] = [];
  for (let i = idx + 1; i < sheet.rows.length; i++) {
    const cells = sheet.rows[i]!.slice(0, colCount).map(c => c.trim());
    if (nonEmpty(cells) === 0) continue;
    if (rows.length >= MAX_ROWS) {
      truncated = true;
      break;
    }
    rows.push({ rowNumber: i + 1, cells });
  }
  return { name: sheet.name, columns, rows, truncated };
};

const escapeCell = (value: string) =>
  /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

const toCsvLine = (cells: string[]) => cells.map(escapeCell).join(',');

/**
 * Serializes a parsed sheet into chunks of CSV text. Every chunk repeats the header and prefixes
 * each row with its original row number so the model can cite rows as evidence.
 */
export const serializeSheetChunks = (sheet: ParsedSheet, chunkRows = CHUNK_ROWS): string[] => {
  const chunks: string[] = [];
  for (let i = 0; i < sheet.rows.length; i += chunkRows) {
    const lines = [
      `Sheet: ${sheet.name}`,
      toCsvLine(['row', ...sheet.columns]),
      ...sheet.rows.slice(i, i + chunkRows).map(r => toCsvLine([String(r.rowNumber), ...r.cells]))
    ];
    chunks.push(lines.join('\n'));
  }
  return chunks;
};
