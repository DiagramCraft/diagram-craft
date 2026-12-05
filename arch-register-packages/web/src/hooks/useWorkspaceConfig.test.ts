import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({
  queryClient: undefined as unknown,
  options: undefined as
    | { mutationFn: (input: unknown) => Promise<unknown>; onSuccess: (value: unknown) => void }
    | undefined,
  replaceAssessmentTypes: vi.fn(),
  replaceCurrencies: vi.fn()
}));

vi.mock('@tanstack/react-query', async importOriginal => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => mocks.queryClient,
  useMutation: (options: typeof mocks.options) => {
    mocks.options = options;
    return options;
  }
}));

vi.mock('../lib/orpcClient', () => ({
  orpcClient: {
    config: {
      assessmentTypes: { replace: mocks.replaceAssessmentTypes },
      currencies: { replace: mocks.replaceCurrencies }
    }
  }
}));

import {
  canSaveReplacement,
  toConfigLoadStatus,
  useUpdateAssessmentTypes,
  useUpdateSupportedCurrencies,
  updateCapabilityConfigurationList,
  workspaceConfigKeys
} from './useWorkspaceConfig';

const WORKSPACE_ID = 'uuid-123';
const WORKSPACE_SLUG = 'my-slug';

describe('workspace config mutations use the workspace slug', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient();
    mocks.queryClient = queryClient;
    mocks.options = undefined;
    vi.clearAllMocks();
  });

  it('useUpdateAssessmentTypes sends the slug and updates the reader cache', async () => {
    const value = [{ id: 'a', name: 'Security', sort_order: 0 }];
    mocks.replaceAssessmentTypes.mockResolvedValue(value);

    useUpdateAssessmentTypes(WORKSPACE_SLUG);
    const input = [{ id: 'a', name: 'Security', sort_order: 0 }];
    const result = await mocks.options!.mutationFn(input);
    await mocks.options!.onSuccess(result);

    expect(mocks.replaceAssessmentTypes).toHaveBeenCalledWith({
      params: { workspace: WORKSPACE_SLUG },
      body: { types: input }
    });
    expect(queryClient.getQueryData(workspaceConfigKeys.assessmentTypes(WORKSPACE_SLUG))).toEqual(
      value
    );
    expect(
      queryClient.getQueryData(workspaceConfigKeys.assessmentTypes(WORKSPACE_ID))
    ).toBeUndefined();
  });

  it('useUpdateSupportedCurrencies sends the slug and updates the reader cache', async () => {
    const value = {
      currencies: [{ code: 'EUR', name: 'Euro' }],
      default_currency: 'EUR'
    };
    mocks.replaceCurrencies.mockResolvedValue(value);

    useUpdateSupportedCurrencies(WORKSPACE_SLUG);
    const result = await mocks.options!.mutationFn(value);
    await mocks.options!.onSuccess(result);

    expect(mocks.replaceCurrencies).toHaveBeenCalledWith({
      params: { workspace: WORKSPACE_SLUG },
      body: value
    });
    expect(queryClient.getQueryData(workspaceConfigKeys.currencies(WORKSPACE_SLUG))).toEqual(value);
    expect(queryClient.getQueryData(workspaceConfigKeys.currencies(WORKSPACE_ID))).toBeUndefined();
  });

  it('a pending read does not overwrite saved currencies when it settles', async () => {
    const oldValue = { currencies: [{ code: 'USD', name: 'Dollar' }], default_currency: 'USD' };
    const newValue = { currencies: [{ code: 'EUR', name: 'Euro' }], default_currency: 'EUR' };
    const key = workspaceConfigKeys.currencies(WORKSPACE_SLUG);

    let resolveRead!: (v: typeof oldValue) => void;
    const read = queryClient.fetchQuery({
      queryKey: key,
      queryFn: () => new Promise<typeof oldValue>(resolve => (resolveRead = resolve))
    });
    read.catch(() => {});

    useUpdateSupportedCurrencies(WORKSPACE_SLUG);
    await mocks.options!.onSuccess(newValue);
    resolveRead(oldValue);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(queryClient.getQueryData(key)).toEqual(newValue);
  });

  it('a pending read does not overwrite a saved capability configuration list', async () => {
    const key = workspaceConfigKeys.capabilityConfigurations(WORKSPACE_SLUG);
    queryClient.setQueryData(key, [{ type: 'a', v: 1 }]);

    let resolveRead!: (v: unknown) => void;
    queryClient
      .fetchQuery({
        queryKey: key,
        staleTime: 0,
        queryFn: () => new Promise(resolve => (resolveRead = resolve))
      })
      .catch(() => {});

    await updateCapabilityConfigurationList<{ type: string; v: number }>(
      queryClient,
      WORKSPACE_SLUG,
      list => [...list, { type: 'b', v: 2 }]
    );
    resolveRead([{ type: 'a', v: 1 }]);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(queryClient.getQueryData(key)).toEqual([
      { type: 'a', v: 1 },
      { type: 'b', v: 2 }
    ]);
  });
});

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
