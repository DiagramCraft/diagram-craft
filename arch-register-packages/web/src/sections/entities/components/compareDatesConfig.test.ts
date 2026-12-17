import { describe, expect, it } from 'vitest';
import { getCompareDatesTargetDate, withCompareDatesTargetDate } from './compareDatesConfig';

describe('getCompareDatesTargetDate', () => {
  it('reads a valid date', () => {
    expect(getCompareDatesTargetDate({ targetDate: '2026-12-31' })).toBe('2026-12-31');
  });

  it('ignores missing, malformed and non-object configs', () => {
    expect(getCompareDatesTargetDate(null)).toBeUndefined();
    expect(getCompareDatesTargetDate('2026-12-31')).toBeUndefined();
    expect(getCompareDatesTargetDate({})).toBeUndefined();
    expect(getCompareDatesTargetDate({ targetDate: 'tomorrow' })).toBeUndefined();
    expect(getCompareDatesTargetDate({ targetDate: 20261231 })).toBeUndefined();
  });
});

describe('withCompareDatesTargetDate', () => {
  it('sets the date, keeping other settings', () => {
    expect(withCompareDatesTargetDate({ other: 1 }, '2026-12-31')).toEqual({
      other: 1,
      targetDate: '2026-12-31'
    });
    expect(withCompareDatesTargetDate(null, '2026-12-31')).toEqual({ targetDate: '2026-12-31' });
  });

  it('clears the date, returning null when nothing else remains', () => {
    expect(withCompareDatesTargetDate({ targetDate: '2026-12-31' }, undefined)).toBeNull();
    expect(withCompareDatesTargetDate({ targetDate: '2026-12-31', other: 1 }, '')).toEqual({
      other: 1
    });
  });
});
