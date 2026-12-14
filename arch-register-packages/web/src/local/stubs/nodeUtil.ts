import { deepEquals } from '@diagram-craft/utils/object';

// `promisify` runs at module level (e.g. gitSource.ts), so it must not throw on load
export const promisify = (_fn: unknown) => () => {
  throw new Error('util.promisify results are not available in the browser demo');
};
// Sufficient for the JSON-like field data the server compares
export const isDeepStrictEqual = (a: unknown, b: unknown) => deepEquals(a, b);
export default { promisify, isDeepStrictEqual };
