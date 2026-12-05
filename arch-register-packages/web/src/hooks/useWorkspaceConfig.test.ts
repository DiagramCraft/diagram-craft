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
  useUpdateAssessmentTypes,
  useUpdateSupportedCurrencies,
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
    mocks.options!.onSuccess(result);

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
    mocks.options!.onSuccess(result);

    expect(mocks.replaceCurrencies).toHaveBeenCalledWith({
      params: { workspace: WORKSPACE_SLUG },
      body: value
    });
    expect(queryClient.getQueryData(workspaceConfigKeys.currencies(WORKSPACE_SLUG))).toEqual(
      value
    );
    expect(
      queryClient.getQueryData(workspaceConfigKeys.currencies(WORKSPACE_ID))
    ).toBeUndefined();
  });
});
