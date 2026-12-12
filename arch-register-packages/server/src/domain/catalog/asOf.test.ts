import { describe, expect, it } from 'vitest';
import { parseAsOf } from './asOf';

describe('parseAsOf', () => {
  it('resolves a date without a time to the end of that UTC day', () => {
    expect(parseAsOf('2026-06-12').toISOString()).toBe('2026-06-12T23:59:59.999Z');
  });

  it('keeps explicit timestamps point-in-time', () => {
    expect(parseAsOf('2026-06-12T00:00:00Z').toISOString()).toBe('2026-06-12T00:00:00.000Z');
  });

  it('returns an invalid date for invalid input', () => {
    expect(Number.isNaN(parseAsOf('invalid').getTime())).toBe(true);
  });
});
