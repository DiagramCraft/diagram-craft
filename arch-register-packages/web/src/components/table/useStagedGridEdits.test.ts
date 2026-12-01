import { describe, expect, test } from 'vitest';
import { countStagedCells, settleResults, stageEdits } from './useStagedGridEdits';

const SAVED: Record<string, unknown> = { 'r1:name': 'Ada', 'r1:n': 1, 'r2:name': 'Grace' };
const saved = (rowId: string, columnId: string) => SAVED[`${rowId}:${columnId}`] ?? null;

describe('stageEdits', () => {
  test('stages changed cells per row', () => {
    const staged = stageEdits(
      {},
      [
        { rowId: 'r1', columnId: 'name', value: 'Ada L.' },
        { rowId: 'r2', columnId: 'name', value: 'G' }
      ],
      saved
    );
    expect(staged).toEqual({ r1: { name: 'Ada L.' }, r2: { name: 'G' } });
    expect(countStagedCells(staged)).toBe(2);
  });

  test('editing a cell back to its saved value removes the change and empty rows', () => {
    const once = stageEdits({}, [{ rowId: 'r1', columnId: 'name', value: 'x' }], saved);
    const back = stageEdits(once, [{ rowId: 'r1', columnId: 'name', value: 'Ada' }], saved);
    expect(back).toEqual({});
  });

  test('treats null and undefined as the same empty value', () => {
    expect(stageEdits({}, [{ rowId: 'r9', columnId: 'x', value: undefined }], saved)).toEqual({});
  });

  test('treats an empty string, an empty list and no value as the same', () => {
    const emptySaved = () => null;
    expect(stageEdits({}, [{ rowId: 'r', columnId: 'c', value: '' }], emptySaved)).toEqual({});
    expect(stageEdits({}, [{ rowId: 'r', columnId: 'c', value: [] }], emptySaved)).toEqual({});
    expect(stageEdits({}, [{ rowId: 'r', columnId: 'c', value: null }], () => '')).toEqual({});
    expect(stageEdits({}, [{ rowId: 'r', columnId: 'c', value: null }], () => [])).toEqual({});
    // a real value is still a change, and so is clearing one
    expect(stageEdits({}, [{ rowId: 'r', columnId: 'c', value: 'x' }], emptySaved)).not.toEqual({});
    expect(stageEdits({}, [{ rowId: 'r', columnId: 'c', value: '' }], () => 'x')).not.toEqual({});
  });

  test('compares structured values deeply', () => {
    const getSaved = () => ({ amount: 1, currency: 'EUR' });
    expect(
      stageEdits(
        {},
        [{ rowId: 'r', columnId: 'c', value: { amount: 1, currency: 'EUR' } }],
        getSaved
      )
    ).toEqual({});
  });

  test('does not mutate the previous map', () => {
    const prev = { r1: { name: 'a' } };
    stageEdits(prev, [{ rowId: 'r1', columnId: 'name', value: 'b' }], saved);
    expect(prev).toEqual({ r1: { name: 'a' } });
  });
});

describe('settleResults', () => {
  const staged = { r1: { name: 'a' }, r2: { name: 'b' }, r3: { name: 'c' } };

  test('removes applied rows and keeps the others with their issue', () => {
    const out = settleResults(staged, {}, [
      { id: 'r1', status: 'applied' },
      { id: 'r2', status: 'conflict', message: 'stale' },
      { id: 'r3', status: 'invalid', message: 'bad' }
    ]);
    expect(out.staged).toEqual({ r2: { name: 'b' }, r3: { name: 'c' } });
    expect(out.issues).toEqual({
      r2: { status: 'conflict', message: 'stale' },
      r3: { status: 'invalid', message: 'bad' }
    });
  });

  test('clears the issue of a row that is applied on retry', () => {
    const out = settleResults({ r1: { name: 'a' } }, { r1: { status: 'conflict' } }, [
      { id: 'r1', status: 'applied' }
    ]);
    expect(out).toEqual({ staged: {}, issues: {} });
  });
});
