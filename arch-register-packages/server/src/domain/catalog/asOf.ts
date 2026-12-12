const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses an `asOf` value. A date without a time means the whole UTC day, so it resolves to the
 * last millisecond of that day and includes everything recorded during it. Timestamps are
 * point-in-time. Invalid input yields an Invalid Date.
 */
export const parseAsOf = (value: string): Date =>
  new Date(DATE_ONLY.test(value) ? `${value}T23:59:59.999Z` : value);
