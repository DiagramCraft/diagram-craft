const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Reads the comparison target date (yyyy-mm-dd) from a Compare dates view config, if valid. */
export const getCompareDatesTargetDate = (config: unknown): string | undefined => {
  if (config == null || typeof config !== 'object') return undefined;
  const { targetDate } = config as { targetDate?: unknown };
  return typeof targetDate === 'string' && ISO_DATE.test(targetDate) ? targetDate : undefined;
};

/** Returns the Compare dates view config with the target date set, or cleared when empty. */
export const withCompareDatesTargetDate = (
  config: unknown,
  targetDate: string | undefined
): unknown => {
  const { targetDate: _previous, ...rest } =
    config != null && typeof config === 'object' ? (config as Record<string, unknown>) : {};
  if (!targetDate) return Object.keys(rest).length > 0 ? rest : null;
  return { ...rest, targetDate };
};
