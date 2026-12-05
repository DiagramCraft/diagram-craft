import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  defineSearchParamSchema,
  enumCodec,
  literalTextCodec,
  numberInRangeCodec,
  omitDefaultCodec,
  parseSearchParams,
  positivePageCodec,
  stringCodec
} from './searchParamCodecs';

describe('literalTextCodec', () => {
  it('keeps strings and converts numbers and booleans to text', () => {
    expect(literalTextCodec.decode('abc')).toBe('abc');
    expect(literalTextCodec.decode(123)).toBe('123');
    expect(literalTextCodec.decode(false)).toBe('false');
  });

  it('rejects other values', () => {
    expect(literalTextCodec.decode(null)).toBeUndefined();
    expect(literalTextCodec.decode(Number.NaN)).toBeUndefined();
    expect(literalTextCodec.decode({})).toBeUndefined();
    expect(literalTextCodec.decode(['a'])).toBeUndefined();
  });
});

describe('search parameter codecs', () => {
  it('accepts strings and rejects non-string values', () => {
    expect(stringCodec.decode('query')).toBe('query');
    expect(stringCodec.decode(123)).toBeUndefined();
    expect(stringCodec.decode(null)).toBeUndefined();
  });

  it('accepts only configured enum values', () => {
    const codec = enumCodec(['table', 'graph'] as const);

    expect(codec.decode('graph')).toBe('graph');
    expect(codec.decode('cards')).toBeUndefined();
    expect(codec.decode(123)).toBeUndefined();
    expectTypeOf(codec.decode('graph')).toEqualTypeOf<'table' | 'graph' | undefined>();
  });

  it('normalizes positive page values and rejects invalid pages', () => {
    expect(positivePageCodec.decode('2')).toBe(2);
    expect(positivePageCodec.decode(3)).toBe(3);
    expect(positivePageCodec.decode(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    expect(positivePageCodec.decode('0')).toBeUndefined();
    expect(positivePageCodec.decode('-1')).toBeUndefined();
    expect(positivePageCodec.decode('1.5')).toBeUndefined();
    expect(positivePageCodec.decode('9007199254740992')).toBeUndefined();
  });

  it('rejects invalid numeric page values', () => {
    expect(positivePageCodec.decode(0)).toBeUndefined();
    expect(positivePageCodec.decode(-1)).toBeUndefined();
    expect(positivePageCodec.decode(1.5)).toBeUndefined();
    expect(positivePageCodec.decode(Number.MAX_SAFE_INTEGER + 1)).toBeUndefined();
    expect(positivePageCodec.decode(Number.NaN)).toBeUndefined();
    expect(positivePageCodec.decode(Number.POSITIVE_INFINITY)).toBeUndefined();
  });

  it('requires decimal digits for page strings', () => {
    expect(positivePageCodec.decode('0x5')).toBeUndefined();
    expect(positivePageCodec.decode('1e1')).toBeUndefined();
    expect(positivePageCodec.decode(' 3 ')).toBeUndefined();
  });

  it('normalizes bounded numbers and omits configured defaults', () => {
    const codec = numberInRangeCodec({ min: 1, max: 10, defaultValue: 5, integer: true });

    expect(codec.decode('3')).toBe(3);
    expect(codec.decode(10)).toBe(10);
    expect(codec.decode('5')).toBeUndefined();
    expect(codec.decode('1.5')).toBeUndefined();
    expect(codec.decode('11')).toBeUndefined();
    expect(codec.decode('Infinity')).toBeUndefined();
    expect(codec.decode('')).toBeUndefined();
  });

  it('accepts JavaScript numeric syntax for bounded numbers', () => {
    const codec = numberInRangeCodec({ min: 1, max: 10 });

    expect(codec.decode('0x5')).toBe(5);
    expect(codec.decode('1e1')).toBe(10);
    expect(codec.decode(' 3 ')).toBe(3);
  });

  it('omits a default enum value while retaining the normalized alternative', () => {
    const codec = omitDefaultCodec(enumCodec(['default', 'alternative'] as const), 'default');

    expect(codec.decode('default')).toBeUndefined();
    expect(codec.decode('alternative')).toBe('alternative');
    expect(codec.decode('unknown')).toBeUndefined();
    expectTypeOf(codec.decode('alternative')).toEqualTypeOf<'alternative' | undefined>();
  });

  it('keeps the full value type when the default is a union-typed variable', () => {
    const createCodec = (defaultValue: 'table' | 'graph') =>
      omitDefaultCodec(enumCodec(['table', 'graph'] as const), defaultValue);

    const codec = createCodec('table');

    expect(codec.decode('table')).toBeUndefined();
    expect(codec.decode('graph')).toBe('graph');
    expectTypeOf(codec.decode('graph')).toEqualTypeOf<'table' | 'graph' | undefined>();

    // @ts-expect-error decode may return 'graph', so it is not assignable to undefined
    const result: undefined = codec.decode('graph');
    expect(result).toBe('graph');
  });

  it('parses only declared fields and validates each field independently', () => {
    const schema = defineSearchParamSchema({
      q: stringCodec,
      category: enumCodec(['entities', 'projects'] as const)
    });

    expect(
      parseSearchParams(schema, {
        q: 'api',
        category: 'unknown',
        extra: 'ignored'
      })
    ).toStrictEqual({ q: 'api', category: undefined });
  });

  it('retains declared keys as undefined for missing or invalid values', () => {
    const schema = defineSearchParamSchema({
      q: stringCodec,
      page: positivePageCodec,
      size: numberInRangeCodec({ min: 1, max: 10, integer: true })
    });

    const result = parseSearchParams(schema, { page: 0, size: 1.5 });

    expect(result).toStrictEqual({ q: undefined, page: undefined, size: undefined });
    expect(Object.keys(result)).toEqual(['q', 'page', 'size']);
  });
});
