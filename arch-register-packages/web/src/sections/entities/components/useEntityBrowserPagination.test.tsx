// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useEntityBrowserPagination } from './useEntityBrowserPagination';

type Props = Parameters<typeof useEntityBrowserPagination>[0];

const baseProps: Props = {
  isPagedBrowse: true,
  q: '',
  conditions: [],
  typeFilter: null,
  ownerFilter: null,
  statusFilter: null,
  projectId: 'project',
  projectScope: 'project'
};

let root: Root;
let result: ReturnType<typeof useEntityBrowserPagination>;

const Harness = (props: Props) => {
  result = useEntityBrowserPagination(props);
  return null;
};

const render = (props: Partial<Props>) =>
  act(() => root.render(<Harness {...baseProps} {...props} />));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe('useEntityBrowserPagination', () => {
  test.each<[string, Partial<Props>, Partial<Props>]>([
    ['selecting a snapshot date', {}, { asOf: '2026-01-01' }],
    ['changing the snapshot date', { asOf: '2026-01-01' }, { asOf: '2026-02-01' }],
    ['clearing the snapshot date', { asOf: '2026-01-01' }, {}],
    ['toggling planned changes', { includePlannedChanges: true }, { includePlannedChanges: false }]
  ])('returns to the first page after %s', (_, before, after) => {
    render(before);
    act(() => result.goToNextPage());
    expect(result.pageIndex).toBe(1);

    render(after);

    expect(result.pageIndex).toBe(0);
  });

  test('keeps the page when nothing changes', () => {
    render({ asOf: '2026-01-01' });
    act(() => result.goToNextPage());

    render({ asOf: '2026-01-01' });

    expect(result.pageIndex).toBe(1);
  });
});
