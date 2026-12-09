import ExcelJS from 'exceljs';
import { MAX_SHEETS, type SheetGrid } from './spreadsheetParser';

const cellToString = (value: ExcelJS.CellValue): string => {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    // Formulas: use the cached result, never evaluate. Hyperlinks/rich text: use their text.
    if ('result' in value) return cellToString(value.result as ExcelJS.CellValue);
    if ('richText' in value) return value.richText.map(t => t.text).join('');
    if ('text' in value) return String(value.text);
    if ('error' in value) return '';
  }
  return String(value);
};

/** Reads an .xlsx buffer into plain string grids. Macros, external links and styles are ignored. */
export const loadWorkbook = async (data: Buffer): Promise<SheetGrid[]> => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(data as unknown as ExcelJS.Buffer);
  return workbook.worksheets
    .filter(ws => ws.state === 'visible')
    .slice(0, MAX_SHEETS)
    .map(ws => {
      const rows: string[][] = [];
      ws.eachRow({ includeEmpty: true }, (row, rowNumber) => {
        const cells: string[] = [];
        for (let c = 1; c <= ws.columnCount; c++) {
          // Merged cells: ExcelJS exposes the master's value on every cell of the merge
          cells.push(cellToString(row.getCell(c).value));
        }
        rows[rowNumber - 1] = cells;
      });
      return { name: ws.name, rows: Array.from(rows, r => r ?? []) };
    });
};
