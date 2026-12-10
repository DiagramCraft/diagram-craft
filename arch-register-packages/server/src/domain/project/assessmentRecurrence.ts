import type { AssessmentRecurrence } from '@arch-register/api-types/assessmentContract';

const DAY_MS = 24 * 60 * 60 * 1000;

export const validateAssessmentRecurrence = (recurrence: AssessmentRecurrence) => {
  switch (recurrence.type) {
    case 'none':
      return;
    case 'weekly':
      if (!Number.isInteger(recurrence.intervalWeeks) || recurrence.intervalWeeks < 1) {
        throw new Error('Weekly recurrence intervalWeeks must be a positive integer');
      }
      return;
    case 'monthly':
      if (!Number.isInteger(recurrence.intervalMonths) || recurrence.intervalMonths < 1) {
        throw new Error('Monthly recurrence intervalMonths must be a positive integer');
      }
      return;
  }
};

export const isSameAssessmentRecurrence = (a: AssessmentRecurrence, b: AssessmentRecurrence) => {
  switch (a.type) {
    case 'none':
      return b.type === 'none';
    case 'weekly':
      return b.type === 'weekly' && a.intervalWeeks === b.intervalWeeks;
    case 'monthly':
      return b.type === 'monthly' && a.intervalMonths === b.intervalMonths;
  }
};

export const computeCycleDueAt = (from: Date, responseWindowDays: number | null): Date | null =>
  responseWindowDays ? new Date(from.getTime() + responseWindowDays * DAY_MS) : null;

export const computeNextOccurrenceAt = (recurrence: AssessmentRecurrence, from: Date): Date => {
  validateAssessmentRecurrence(recurrence);
  switch (recurrence.type) {
    case 'none':
      throw new Error('Cannot compute the next occurrence for a non-recurring assessment');
    case 'weekly':
      return new Date(from.getTime() + recurrence.intervalWeeks * 7 * DAY_MS);
    case 'monthly': {
      // Clamp to the last day of the target month (e.g. Jan 31 -> Feb 28/29)
      // instead of letting Date roll over into the following month.
      const targetMonth = from.getUTCMonth() + recurrence.intervalMonths;
      const lastDay = new Date(Date.UTC(from.getUTCFullYear(), targetMonth + 1, 0)).getUTCDate();
      return new Date(
        Date.UTC(
          from.getUTCFullYear(),
          targetMonth,
          Math.min(from.getUTCDate(), lastDay),
          from.getUTCHours(),
          from.getUTCMinutes(),
          from.getUTCSeconds(),
          from.getUTCMilliseconds()
        )
      );
    }
  }
};
