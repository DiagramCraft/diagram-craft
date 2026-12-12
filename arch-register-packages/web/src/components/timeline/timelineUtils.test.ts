import { describe, expect, it } from 'vitest';
import {
  buildTimelineRange,
  formatTimelineDate,
  getTodayTimelinePx,
  groupByDate,
  parseTimelineDate,
  stringDateToTimelinePx,
  type TimelineColumnWidths
} from './timelineUtils';

const COLUMN_WIDTHS: TimelineColumnWidths = { month: 72, quarter: 100, year: 136 };

describe('timelineUtils', () => {
  it('groups items by date, earliest first', () => {
    const saved = { date: '2027-01-07', type: 'saved_version', count: 1 };
    const planned = { date: '2027-01-05', type: 'future_update', count: 2 };
    const applied = { date: '2027-01-07', type: 'applied', count: 1 };

    expect(groupByDate([saved, planned, applied])).toEqual([
      { date: '2027-01-05', markers: [planned] },
      { date: '2027-01-07', markers: [saved, applied] }
    ]);
  });

  it('parses both date-only and datetime strings', () => {
    const dateOnly = parseTimelineDate('2026-06-14');
    expect(dateOnly?.getFullYear()).toBe(2026);
    expect(dateOnly?.getMonth()).toBe(5);
    expect(dateOnly?.getDate()).toBe(14);
    expect(parseTimelineDate('2026-06-14T10:30:00Z')?.toISOString()).toBe(
      '2026-06-14T10:30:00.000Z'
    );
    expect(parseTimelineDate('')).toBeNull();
    expect(parseTimelineDate('not-a-date')).toBeNull();
  });

  it('builds quarter columns and marks the current quarter', () => {
    const today = new Date('2026-06-14T00:00:00Z');
    const range = buildTimelineRange({
      dates: [new Date('2026-03-01T00:00:00Z'), new Date('2026-10-01T00:00:00Z')],
      zoom: 'quarter',
      columnWidths: COLUMN_WIDTHS,
      today
    });

    expect(range.columns.map(column => column.label)).toEqual([
      "Q4 '25",
      "Q1 '26",
      "Q2 '26",
      "Q3 '26",
      "Q4 '26",
      "Q1 '27"
    ]);
    expect(range.columns.find(column => column.isCurrent)?.label).toBe("Q2 '26");
  });

  it('applies fallback dates when no dated records exist', () => {
    const today = new Date('2026-06-14T00:00:00Z');
    const range = buildTimelineRange({
      dates: [],
      zoom: 'year',
      columnWidths: COLUMN_WIDTHS,
      today,
      fallbackDates: [new Date('2025-01-01T00:00:00Z'), new Date('2027-12-31T00:00:00Z')]
    });

    expect(range.columns[0]?.label).toBe('2024');
    expect(range.columns.at(-1)?.label).toBe('2029');
  });

  it('aligns March 1 with the third 76 px month column and interpolates inside it', () => {
    const range = buildTimelineRange({
      dates: [new Date(2026, 1, 1)],
      zoom: 'month',
      columnWidths: { ...COLUMN_WIDTHS, month: 76 },
      today: new Date(2026, 1, 15)
    });
    const marchStart = new Date(2026, 2, 1);
    const aprilStart = new Date(2026, 3, 1);
    const marchMidpoint = new Date((marchStart.getTime() + aprilStart.getTime()) / 2);

    expect(range.columns.map(column => column.label)).toEqual(["Jan '26", "Feb '26", "Mar '26"]);
    expect(stringDateToTimelinePx('2026-03-01', range)).toBe(152);
    expect(range.dateToPx(marchMidpoint)).toBe(190);
    expect(range.dateToPx(new Date(marchStart.getTime() - 1))).toBeLessThan(152);
  });

  it.each([
    ['quarter', new Date(2026, 0, 1), new Date(2026, 6, 1)],
    ['year', new Date(2024, 0, 1), new Date(2025, 0, 1)]
  ] as const)('maps every %s start to the corresponding header offset', (zoom, start, end) => {
    const range = buildTimelineRange({
      dates: [end],
      zoom,
      columnWidths: COLUMN_WIDTHS,
      today: start
    });

    range.columns.forEach((column, index) => {
      expect(range.dateToPx(column.date)).toBe(index * COLUMN_WIDTHS[zoom]);
    });
  });

  it('maps range edges, clamps outside dates and handles missing dates', () => {
    const range = buildTimelineRange({
      dates: [],
      zoom: 'year',
      columnWidths: COLUMN_WIDTHS,
      today: new Date(2026, 5, 14)
    });

    expect(range.dateToPx(range.rangeStart)).toBe(0);
    expect(range.dateToPx(range.rangeEnd)).toBe(range.totalWidth);
    expect(range.dateToPx(new Date(2000, 0, 1))).toBe(0);
    expect(getTodayTimelinePx(new Date(2100, 0, 1), range)).toBe(range.totalWidth);
    expect(range.dateToPx(null)).toBe(0);
    expect(stringDateToTimelinePx('not-a-date', range)).toBeNull();
    expect(getTodayTimelinePx(new Date(NaN), range)).toBeNull();
    expect(getTodayTimelinePx(range.rangeStart, { ...range, totalWidth: 0 })).toBeNull();
  });

  it('formats timeline dates consistently', () => {
    expect(formatTimelineDate('2026-06-14')).toBe('Jun 14, 2026');
    expect(formatTimelineDate(null)).toBe('—');
  });
});
