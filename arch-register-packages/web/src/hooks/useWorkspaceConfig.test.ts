import { describe, expect, it } from 'vitest';
import { canSaveReplacement, toConfigLoadStatus } from './useWorkspaceConfig';

describe('toConfigLoadStatus', () => {
  it('is pending while loading or disabled', () => {
    expect(toConfigLoadStatus({ isError: false, data: undefined })).toBe('pending');
  });

  it('is error when the read failed without a baseline', () => {
    expect(toConfigLoadStatus({ isError: true, data: undefined })).toBe('error');
  });

  it('is success for a loaded empty list', () => {
    expect(toConfigLoadStatus({ isError: false, data: [] })).toBe('success');
  });

  it('keeps the baseline when a background refetch fails', () => {
    expect(toConfigLoadStatus({ isError: true, data: [{ id: 'a' }] })).toBe('success');
  });
});

describe('canSaveReplacement', () => {
  it.each([
    ['pending', false],
    ['error', false],
    ['success', true]
  ] as const)('%s -> %s', (status, expected) => {
    expect(canSaveReplacement(status)).toBe(expected);
  });
});
