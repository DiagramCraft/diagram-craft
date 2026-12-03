// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { EntityBatchResult, EntityRecord } from '@arch-register/api-types/entityContract';
import type { EntitySchema } from '@arch-register/api-types/schemaContract';
import { entitiesBySchemaQuery } from '../../../queries/entities';
import { EntityGrid } from './EntityGrid';

const api = vi.hoisted(() => ({
  entities: { batchUpdate: vi.fn(), get: vi.fn(), list: vi.fn() },
  entityChanges: { submit: vi.fn(), submitBulk: vi.fn() },
  relations: { list: vi.fn() }
}));

vi.mock('../../../lib/orpcClient', () => ({ orpcClient: api }));
vi.mock('../../../auth/WorkspaceAuthorizationContext', () => ({
  useWorkspaceAuthorization: () => ({ getFieldGroupAccess: () => 'edit' })
}));
vi.mock('../../../hooks/useEnums', () => ({ useEnums: () => ({ data: [] }) }));
vi.mock('../../../hooks/useWorkspaceMembers', () => ({
  useWorkspaceMembers: () => ({ data: [] })
}));

const schema = { id: 'service', name: 'Service', fields: [] } as unknown as EntitySchema;
const schemaMap = new Map([[schema.id, { schema, index: 0 }]]);
const row = (id: string, version: number, approval?: 'required'): EntityRecord =>
  ({
    _uid: id,
    _schema: { id: schema.id, name: schema.name },
    _name: id,
    _version: version,
    _approvalPolicyOverride: approval,
    canEdit: true
  }) as EntityRecord;

let host: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  queryClient = new QueryClient();
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
});

const render = (rows: EntityRecord[], activeSchema = schema) =>
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <EntityGrid
          workspaceId="workspace"
          schema={activeSchema}
          rows={rows}
          schemaMap={schemaMap}
          schemas={[activeSchema]}
          relationSchemas={[]}
          teams={[]}
          lifecycleStates={[]}
          onExit={() => {}}
        />
      </QueryClientProvider>
    )
  );

const pasteCells = (text: string, column = 0) => {
  act(() => {
    const cell = host.querySelectorAll('tbody td')[column]!;
    cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  });
  act(() => {
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => text } });
    host.querySelector('table')!.dispatchEvent(paste);
  });
};

const save = async () => {
  const button = [...host.querySelectorAll('button')].find(el =>
    el.textContent?.startsWith('Save')
  );
  expect(button?.disabled).toBe(false);
  await act(async () => button!.click());
};

test('saves against the staged version after a refetch and disables editing during the request', async () => {
  const pending = Promise.withResolvers<{ results: EntityBatchResult[] }>();
  api.entities.batchUpdate.mockReturnValue(pending.promise);
  render([row('service-a', 1)]);
  pasteCells('First edit');
  render([{ ...row('service-a', 2), _name: 'Refetched name' }]);
  await save();

  expect(api.entities.batchUpdate).toHaveBeenCalledWith({
    params: { workspace: 'workspace' },
    body: { patches: [{ id: 'service-a', version: 1, changes: { _name: 'First edit' } }] }
  });
  pasteCells('Edit while saving');
  expect(host.querySelector('tbody td')?.textContent).toBe('First edit');

  await act(async () =>
    pending.resolve({ results: [{ id: 'service-a', status: 'conflict', message: 'Stale' }] })
  );
  expect(host.querySelector('tbody td')?.textContent).toBe('First edit');
  expect(host.querySelector('tbody td')?.getAttribute('title')).toBe('Stale');
});

test('submits one approval-required row while saving ordinary rows directly', async () => {
  const governed = row('governed', 3, 'required');
  api.entities.batchUpdate.mockResolvedValue({ results: [{ id: 'ordinary', status: 'applied' }] });
  api.entities.get.mockResolvedValue(governed);
  api.entityChanges.submit.mockResolvedValue({});
  render([row('ordinary', 2), governed]);
  pasteCells('Updated ordinary\nUpdated governed');
  await save();

  expect(api.entities.batchUpdate).toHaveBeenCalledWith({
    params: { workspace: 'workspace' },
    body: { patches: [{ id: 'ordinary', version: 2, changes: { _name: 'Updated ordinary' } }] }
  });
  expect(api.entityChanges.submit).toHaveBeenCalledWith({
    params: { workspace: 'workspace', id: 'governed' },
    body: { baseVersion: 3, proposedState: expect.objectContaining({ _name: 'Updated governed' }) }
  });
  expect(api.entityChanges.submitBulk).not.toHaveBeenCalled();
  expect(host.textContent).toContain('1 sent for approval');
});

test('keeps a governed row staged if the current version differs from the version edited', async () => {
  api.entities.get.mockResolvedValue(row('governed', 4, 'required'));
  render([row('governed', 3, 'required')]);
  pasteCells('Proposed name');
  await save();

  expect(api.entityChanges.submit).not.toHaveBeenCalled();
  expect(api.entityChanges.submitBulk).not.toHaveBeenCalled();
  expect(host.querySelector('tbody td')?.textContent).toBe('Proposed name');
  expect(host.textContent).toContain('1 not saved');
});

test('refreshes typed-relation cells from the server after saving a link', async () => {
  const activeSchema: EntitySchema = {
    ...schema,
    fields: [
      {
        id: 'dependsOn',
        name: 'Depends on',
        type: 'typedRelation',
        requirementLevel: null,
        relationSchemaId: 'dependency',
        direction: 'out',
        minCount: 0,
        maxCount: -1
      }
    ]
  };
  const targets = [row('target', 1)];
  queryClient.setQueryData(entitiesBySchemaQuery('workspace', activeSchema.id).queryKey, targets);
  api.entities.list.mockResolvedValue({ items: targets });
  api.relations.list.mockResolvedValue({ items: [], total: 0 });
  await act(async () => render([row('source', 1)], activeSchema));
  await vi.waitFor(() => expect(api.relations.list).toHaveBeenCalledTimes(1));

  pasteCells('target', 3);
  api.entities.batchUpdate.mockResolvedValue({ results: [{ id: 'source', status: 'applied' }] });
  api.relations.list.mockResolvedValue({
    items: [{ _uid: 'link', _in: { id: 'target' }, _out: { id: 'source' } }],
    total: 1
  });
  await save();

  expect(api.relations.list).toHaveBeenCalledTimes(2);
  expect(host.querySelectorAll('tbody td')[3]?.textContent).toBe('target');
  expect(host.querySelectorAll('tbody td')[3]?.hasAttribute('data-dirty')).toBe(false);
});
