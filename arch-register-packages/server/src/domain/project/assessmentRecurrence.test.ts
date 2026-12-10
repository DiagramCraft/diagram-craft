import { describe, expect, it } from 'vitest';
import {
  computeCycleDueAt,
  computeNextOccurrenceAt,
  validateAssessmentRecurrence
} from './assessmentRecurrence';

describe('computeCycleDueAt', () => {
  const from = new Date('2026-01-01T00:00:00.000Z');

  it('adds the response window in days', () => {
    expect(computeCycleDueAt(from, 14)).toEqual(new Date('2026-01-15T00:00:00.000Z'));
  });

  it('returns null without a window', () => {
    expect(computeCycleDueAt(from, null)).toBeNull();
  });
});

describe('validateAssessmentRecurrence', () => {
  it('accepts a none recurrence', () => {
    expect(() => validateAssessmentRecurrence({ type: 'none' })).not.toThrow();
  });

  it('rejects a non-positive weekly interval', () => {
    expect(() => validateAssessmentRecurrence({ type: 'weekly', intervalWeeks: 0 })).toThrow(
      /positive integer/
    );
  });

  it('rejects a non-positive monthly interval', () => {
    expect(() => validateAssessmentRecurrence({ type: 'monthly', intervalMonths: -1 })).toThrow(
      /positive integer/
    );
  });
});

describe('computeNextOccurrenceAt', () => {
  const from = new Date('2026-01-01T00:00:00.000Z');

  it('throws for a none recurrence', () => {
    expect(() => computeNextOccurrenceAt({ type: 'none' }, from)).toThrow();
  });

  it('adds N weeks for a weekly recurrence', () => {
    const next = computeNextOccurrenceAt({ type: 'weekly', intervalWeeks: 2 }, from);
    expect(next.toISOString()).toBe('2026-01-15T00:00:00.000Z');
  });

  it('adds N months for a monthly recurrence (quarterly = intervalMonths: 3)', () => {
    const next = computeNextOccurrenceAt({ type: 'monthly', intervalMonths: 3 }, from);
    expect(next.toISOString()).toBe('2026-04-01T00:00:00.000Z');
  });

  const monthly = (iso: string, intervalMonths = 1) =>
    computeNextOccurrenceAt({ type: 'monthly', intervalMonths }, new Date(iso)).toISOString();

  it('clamps Jan 31 to Feb 28 in a non-leap year', () => {
    expect(monthly('2026-01-31T00:00:00.000Z')).toBe('2026-02-28T00:00:00.000Z');
  });

  it('clamps Jan 31 to Feb 29 in a leap year', () => {
    expect(monthly('2028-01-31T00:00:00.000Z')).toBe('2028-02-29T00:00:00.000Z');
  });

  it('continues from the clamped date on the following cycle', () => {
    expect(monthly('2026-02-28T00:00:00.000Z')).toBe('2026-03-28T00:00:00.000Z');
  });

  it('preserves time of day when clamping', () => {
    expect(monthly('2026-01-31T13:45:10.123Z')).toBe('2026-02-28T13:45:10.123Z');
  });

  it('handles year rollover with clamping', () => {
    expect(monthly('2025-11-30T00:00:00.000Z', 3)).toBe('2026-02-28T00:00:00.000Z');
    expect(monthly('2025-12-31T00:00:00.000Z', 2)).toBe('2026-02-28T00:00:00.000Z');
  });

  it('handles intervals longer than a year', () => {
    expect(monthly('2026-01-31T00:00:00.000Z', 13)).toBe('2027-02-28T00:00:00.000Z');
  });
});
