import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { updateCapabilityConfigurationList, workspaceConfigKeys } from './useWorkspaceConfig';

type Item = { type: string; v?: number };

const setup = (initial?: Item[]) => {
  const queryClient = new QueryClient();
  const key = workspaceConfigKeys.capabilityConfigurations('ws');
  if (initial) queryClient.setQueryData(key, initial);
  return { queryClient, key };
};

const upsert = (value: Item) => (list: Item[]) => [
  ...list.filter(c => c.type !== value.type),
  value
];
const remove = (type: string) => (list: Item[]) => list.filter(c => c.type !== type);

describe('updateCapabilityConfigurationList', () => {
  it('upsert replaces by type and preserves unrelated entries', async () => {
    const { queryClient, key } = setup([{ type: 'a', v: 1 }, { type: 'b' }]);
    await updateCapabilityConfigurationList(queryClient, 'ws', upsert({ type: 'a', v: 2 }));
    expect(queryClient.getQueryData(key)).toEqual([{ type: 'b' }, { type: 'a', v: 2 }]);
  });

  it('delete removes only the given type', async () => {
    const { queryClient, key } = setup([{ type: 'a' }, { type: 'b' }]);
    await updateCapabilityConfigurationList(queryClient, 'ws', remove('a'));
    expect(queryClient.getQueryData(key)).toEqual([{ type: 'b' }]);
  });

  it.each([
    ['upsert', upsert({ type: 'a' })],
    ['delete', remove('a')]
  ])('%s without cached list writes no snapshot and invalidates', async (_n, fn) => {
    const { queryClient, key } = setup();
    await updateCapabilityConfigurationList(queryClient, 'ws', fn);
    expect(queryClient.getQueryData(key)).toBeUndefined();
  });

  it('invalidates a stale-but-present non-list cache entry instead of overwriting', async () => {
    const { queryClient, key } = setup();
    queryClient.setQueryData(key, undefined);
    await updateCapabilityConfigurationList(queryClient, 'ws', upsert({ type: 'a' }));
    expect(queryClient.getQueryData(key)).toBeUndefined();
  });
});
