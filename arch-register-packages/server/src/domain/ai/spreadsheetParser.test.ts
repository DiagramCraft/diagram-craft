import { describe, expect, it } from 'vitest';
import { MAX_COLUMNS, MAX_ROWS, parseSheet, serializeSheetChunks } from './spreadsheetParser';

describe('parseSheet', () => {
  it('detects the header row below a title row', () => {
    const parsed = parseSheet({
      name: 'Apps',
      rows: [['Application inventory'], [], ['Name', 'Owner'], ['CRM', 'Sales'], ['ERP', 'Finance']]
    });
    expect(parsed.columns).toEqual(['Name', 'Owner']);
    expect(parsed.rows).toEqual([
      { rowNumber: 4, cells: ['CRM', 'Sales'] },
      { rowNumber: 5, cells: ['ERP', 'Finance'] }
    ]);
    expect(parsed.truncated).toBe(false);
  });

  it('names blank headers and skips empty rows', () => {
    const parsed = parseSheet({
      name: 'S',
      rows: [
        ['Name', '', 'Owner'],
        ['', '', ''],
        ['CRM', 'x', 'Sales']
      ]
    });
    expect(parsed.columns).toEqual(['Name', 'Column 2', 'Owner']);
    expect(parsed.rows).toHaveLength(1);
  });

  it('returns an empty sheet when there is no content', () => {
    expect(parseSheet({ name: 'S', rows: [[''], []] }).rows).toEqual([]);
  });

  it('applies row and column limits', () => {
    const wide = Array.from({ length: MAX_COLUMNS + 5 }, (_, i) => `c${i}`);
    const rows = [wide, ...Array.from({ length: MAX_ROWS + 3 }, () => wide)];
    const parsed = parseSheet({ name: 'S', rows });
    expect(parsed.columns).toHaveLength(MAX_COLUMNS);
    expect(parsed.rows).toHaveLength(MAX_ROWS);
    expect(parsed.truncated).toBe(true);
  });
});

describe('serializeSheetChunks', () => {
  it('repeats the header per chunk and keeps original row numbers', () => {
    const parsed = parseSheet({
      name: 'Apps',
      rows: [
        ['Name', 'Note'],
        ['A', 'x,y'],
        ['B', ''],
        ['C', 'z']
      ]
    });
    const chunks = serializeSheetChunks(parsed, 2);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toBe('Sheet: Apps\nrow,Name,Note\n2,A,"x,y"\n3,B,');
    expect(chunks[1]).toBe('Sheet: Apps\nrow,Name,Note\n4,C,z');
  });
});
