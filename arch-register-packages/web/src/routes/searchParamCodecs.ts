export type SearchParamCodec<T> = {
  readonly decode: (value: unknown) => T | undefined;
};

type AnySearchParamCodec = SearchParamCodec<unknown>;

export type SearchParamSchema = Record<string, AnySearchParamCodec>;

export type SearchParamCodecOutput<TCodec> =
  TCodec extends SearchParamCodec<infer TValue> ? TValue : never;

export type SearchParamsFromSchema<TSchema extends SearchParamSchema> = {
  -readonly [K in keyof TSchema]?: SearchParamCodecOutput<TSchema[K]>;
};

export const defineSearchParamCodec = <T>(
  decode: SearchParamCodec<T>['decode']
): SearchParamCodec<T> => ({ decode });

export const defineSearchParamSchema = <const TSchema extends SearchParamSchema>(
  schema: TSchema
): TSchema => schema;

/**
 * Decodes every key declared in `schema` from `raw`. Undeclared keys are dropped, and each declared
 * key is always present on the result - with `undefined` when missing or invalid.
 */
export const parseSearchParams = <const TSchema extends SearchParamSchema>(
  schema: TSchema,
  raw: Record<string, unknown>
): SearchParamsFromSchema<TSchema> => {
  const parsed = {} as SearchParamsFromSchema<TSchema>;

  for (const [key, codec] of Object.entries(schema)) {
    (parsed as Record<string, unknown>)[key] = codec.decode(raw[key]);
  }

  return parsed;
};

export const stringCodec = defineSearchParamCodec(value =>
  typeof value === 'string' ? value : undefined
);

/**
 * Like `stringCodec`, but also accepts numbers and booleans, which the router's JSON search parser
 * produces for unquoted values such as `?q=123` or `?q=true`. These are turned back into text.
 */
export const literalTextCodec = defineSearchParamCodec(value =>
  typeof value === 'string'
    ? value
    : typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
      ? String(value)
      : undefined
);

/** Accepts only strings equal to one of `values`, returning the matched literal. */
export const enumCodec = <const TValues extends readonly string[]>(
  values: TValues
): SearchParamCodec<TValues[number]> =>
  defineSearchParamCodec(value =>
    values.find((candidate): candidate is TValues[number] => candidate === value)
  );

type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;

type IsSingleLiteral<T> = [T] extends [never]
  ? false
  : IsUnion<T> extends false
    ? string extends T
      ? false
      : number extends T
        ? false
        : true
    : false;

/**
 * Only a single literal default can be excluded from the output type. For union or widened
 * defaults the runtime omits just one value, so the output type stays `T`.
 */
export type OmitDefault<T, TDefault> =
  IsSingleLiteral<TDefault> extends true ? Exclude<T, TDefault> : T;

/**
 * Decodes with `codec` and maps the single value `defaultValue` to `undefined`. Only that exact
 * value is omitted; the output type is narrowed only when `defaultValue` is a single literal type.
 */
export const omitDefaultCodec = <T, const TDefault extends T>(
  codec: SearchParamCodec<T>,
  defaultValue: TDefault
): SearchParamCodec<OmitDefault<T, TDefault>> =>
  defineSearchParamCodec(value => {
    const decoded = codec.decode(value);
    return decoded === undefined || decoded === defaultValue
      ? undefined
      : (decoded as OmitDefault<T, TDefault>);
  });

export type NumberInRangeOptions = {
  min: number;
  max: number;
  defaultValue?: number;
  integer?: boolean;
};

/**
 * Accepts numbers, or strings that JavaScript `Number()` parses (so `'0x5'`, `'1e1'` and padded
 * `' 3 '` are accepted; empty strings, `NaN` and infinities are not). The value must lie within
 * `[min, max]` and be an integer when `integer` is set. `defaultValue` is omitted (`undefined`).
 */
export const numberInRangeCodec = ({
  min,
  max,
  defaultValue,
  integer = false
}: NumberInRangeOptions): SearchParamCodec<number> =>
  defineSearchParamCodec(value => {
    const parsed =
      typeof value === 'number'
        ? value
        : typeof value === 'string' && value.trim() !== ''
          ? Number(value)
          : NaN;

    if (!Number.isFinite(parsed)) return undefined;
    if (integer && !Number.isInteger(parsed)) return undefined;
    if (parsed < min || parsed > max) return undefined;
    return parsed === defaultValue ? undefined : parsed;
  });

/**
 * Accepts safe integers greater than zero. Unlike `numberInRangeCodec`, string input must consist
 * of decimal digits only.
 */
export const positivePageCodec = defineSearchParamCodec(value => {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }

  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const page = Number(value);
    return Number.isSafeInteger(page) && page > 0 ? page : undefined;
  }

  return undefined;
});
