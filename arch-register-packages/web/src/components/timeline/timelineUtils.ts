import type { CSSProperties } from 'react';
import { toLocalDate } from '../../sections/baselines/baselineEffectiveDate';

export type TimelineZoom = 'month' | 'quarter' | 'year';

export type TimelineColumn = {
  date: Date;
  label: string;
  width: number;
  isCurrent: boolean;
};

export type TimelineRange = {
  rangeStart: Date;
  rangeEnd: Date;
  columns: TimelineColumn[];
  totalWidth: number;
  dateToPx: (date: Date | null) => number;
};

export type TimelineColumnWidths = Record<TimelineZoom, number>;

type BuildTimelineRangeArgs = {
  dates: Date[];
  zoom: TimelineZoom;
  columnWidths: TimelineColumnWidths;
  today?: Date;
  fallbackDates?: Date[];
};

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const parseTimelineDate = (value: unknown): Date | null => {
  if (typeof value !== 'string' || value === '') return null;
  const date = DATE_ONLY_RE.test(value) ? new Date(`${value}T00:00:00`) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const formatTimelineDate = (
  value: unknown,
  options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' },
  locale = 'en-US'
) => {
  const date = value instanceof Date ? value : parseTimelineDate(value);
  if (!date) return '—';
  return date.toLocaleDateString(locale, options);
};

/** Track position in percent of local midnight on `value`, clamped to the track. */
export const timelineDateToPos = (value: string, startMs: number, rangeMs: number) => {
  const date = parseTimelineDate(value);
  if (!date || rangeMs <= 0) return 0;
  return Math.max(0, Math.min(100, ((date.getTime() - startMs) / rangeMs) * 100));
};

/** Local calendar date at a track position, as yyyy-mm-dd. */
export const timelinePosToDate = (pct: number, startMs: number, rangeMs: number) =>
  // Rounded as `Date` truncates, so float error just short of midnight would lose a day
  toLocalDate(new Date(Math.round(startMs + (pct / 100) * rangeMs)));

/** Splits items by their date-only (`YYYY-MM-DD`) string, earliest date first. */
export const groupByDate = <T extends { date: string }>(items: T[]) => {
  const byDate = new Map<string, T[]>();
  for (const item of items) {
    const existing = byDate.get(item.date);
    if (existing) existing.push(item);
    else byDate.set(item.date, [item]);
  }
  return [...byDate]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, markers]) => ({ date, markers }));
};

const getTimelineColumnEnd = ({ date }: TimelineColumn, zoom: TimelineZoom): Date => {
  const months = { month: 1, quarter: 3, year: 12 }[zoom];
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
};

export const buildTimelineColumns = (
  minDate: Date,
  maxDate: Date,
  zoom: TimelineZoom,
  columnWidths: TimelineColumnWidths,
  locale = 'en-US',
  today = new Date()
): TimelineColumn[] => {
  const width = columnWidths[zoom];
  const columns: TimelineColumn[] = [];

  if (zoom === 'month') {
    let date = new Date(minDate.getFullYear(), minDate.getMonth() - 1, 1);
    const end = new Date(maxDate.getFullYear(), maxDate.getMonth() + 2, 1);
    while (date < end) {
      const isCurrent =
        date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth();
      const month = date.toLocaleString(locale, { month: 'short' });
      columns.push({
        date: new Date(date),
        label: `${month} '${String(date.getFullYear()).slice(2)}`,
        width,
        isCurrent
      });
      date = new Date(date.getFullYear(), date.getMonth() + 1, 1);
    }
  } else if (zoom === 'quarter') {
    let date = new Date(minDate.getFullYear(), Math.floor(minDate.getMonth() / 3) * 3 - 3, 1);
    const end = new Date(maxDate.getFullYear(), Math.ceil((maxDate.getMonth() + 1) / 3) * 3 + 3, 1);
    while (date < end) {
      const quarter = Math.floor(date.getMonth() / 3) + 1;
      const currentQuarter = Math.floor(today.getMonth() / 3) + 1;
      columns.push({
        date: new Date(date),
        label: `Q${quarter} '${String(date.getFullYear()).slice(2)}`,
        width,
        isCurrent: date.getFullYear() === today.getFullYear() && quarter === currentQuarter
      });
      date = new Date(date.getFullYear(), date.getMonth() + 3, 1);
    }
  } else {
    let year = minDate.getFullYear() - 1;
    const endYear = maxDate.getFullYear() + 2;
    while (year <= endYear) {
      columns.push({
        date: new Date(year, 0, 1),
        label: String(year),
        width,
        isCurrent: year === today.getFullYear()
      });
      year++;
    }
  }

  return columns;
};

export const buildTimelineRange = ({
  dates,
  zoom,
  columnWidths,
  today = new Date(),
  fallbackDates = []
}: BuildTimelineRangeArgs): TimelineRange => {
  const resolvedDates = [today, ...dates, ...fallbackDates];
  if (resolvedDates.length < 2) {
    resolvedDates.push(new Date(today.getFullYear() + 1, 0, 1));
  }

  const minDate = new Date(Math.min(...resolvedDates.map(date => date.getTime())));
  const maxDate = new Date(Math.max(...resolvedDates.map(date => date.getTime())));
  const columns = buildTimelineColumns(minDate, maxDate, zoom, columnWidths, 'en-US', today);
  const rangeStart = columns[0]?.date ?? minDate;
  const rangeEnd =
    columns.length > 0 ? getTimelineColumnEnd(columns[columns.length - 1]!, zoom) : maxDate;
  const startTime = rangeStart.getTime();
  const endTime = rangeEnd.getTime();
  let totalWidth = 0;
  const periods = columns.map(column => {
    const period = { start: column.date.getTime(), left: totalWidth, width: column.width };
    totalWidth += column.width;
    return period;
  });

  const dateToPx = (date: Date | null) => {
    if (!date || periods.length === 0) return 0;
    const time = date.getTime();
    if (Number.isNaN(time) || time <= startTime) return 0;
    if (time >= endTime) return totalWidth;

    // Find the last column whose start is at or before this date.
    let columnIndex = 0;
    let upperBound = periods.length;
    while (upperBound - columnIndex > 1) {
      const middle = Math.floor((columnIndex + upperBound) / 2);
      if (time < periods[middle]!.start) upperBound = middle;
      else columnIndex = middle;
    }

    const { start, left, width } = periods[columnIndex]!;
    const end = periods[columnIndex + 1]?.start ?? endTime;
    return left + ((time - start) / (end - start)) * width;
  };

  return { rangeStart, rangeEnd, columns, totalWidth, dateToPx };
};

export const stringDateToTimelinePx = (value: string | null | undefined, range: TimelineRange) => {
  const date = parseTimelineDate(value);
  return date ? range.dateToPx(date) : null;
};

export const getTodayTimelinePx = (today: Date, range: TimelineRange) =>
  range.totalWidth > 0 && !Number.isNaN(today.getTime()) ? range.dateToPx(today) : null;

export const getTimelineMinWidthStyle = (
  labelWidth: number,
  totalWidth: number,
  style?: CSSProperties
): CSSProperties => ({
  minWidth: labelWidth + totalWidth,
  position: 'relative',
  ...style
});
