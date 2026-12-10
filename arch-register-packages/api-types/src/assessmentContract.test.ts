import { describe, expect, it } from 'vitest';
import { assessmentContract, getAssessmentRecurrenceError } from './assessmentContract';

type BodySchema = { safeParse: (value: unknown) => { success: boolean } };

const bodySchema = (route: 'create' | 'update'): BodySchema =>
  (
    assessmentContract.assessments[route]['~orpc'].inputSchema as unknown as {
      shape: { body: BodySchema };
    }
  ).shape.body;

const base = { project_id: 'p1', name: 'a' };
const weekly = { type: 'weekly', intervalWeeks: 1 } as const;

describe('getAssessmentRecurrenceError', () => {
  it('accepts one-off assessments regardless of window', () => {
    expect(getAssessmentRecurrenceError({ type: 'none' }, null)).toBeNull();
  });
  it('requires a positive window when recurring', () => {
    expect(getAssessmentRecurrenceError(weekly, null)).not.toBeNull();
    expect(getAssessmentRecurrenceError(weekly, undefined)).not.toBeNull();
  });
  it('rejects a window longer than the shortest cycle', () => {
    expect(getAssessmentRecurrenceError(weekly, 8)).not.toBeNull();
    expect(getAssessmentRecurrenceError(weekly, 7)).toBeNull();
    expect(getAssessmentRecurrenceError({ type: 'monthly', intervalMonths: 1 }, 28)).toBeNull();
  });
});

describe('assessment request bodies', () => {
  it('validates the submitted configuration on create', () => {
    const create = bodySchema('create');
    expect(create.safeParse({ ...base, recurrence: weekly }).success).toBe(false);
    expect(
      create.safeParse({ ...base, recurrence: weekly, response_window_days: 10 }).success
    ).toBe(false);
    expect(create.safeParse({ ...base, recurrence: weekly, response_window_days: 5 }).success).toBe(
      true
    );
  });

  it('defers the combined check to the merged configuration on update', () => {
    const update = bodySchema('update');
    expect(update.safeParse({ ...base, recurrence: weekly }).success).toBe(true);
    expect(update.safeParse({ ...base, response_window_days: null }).success).toBe(true);
  });
});
