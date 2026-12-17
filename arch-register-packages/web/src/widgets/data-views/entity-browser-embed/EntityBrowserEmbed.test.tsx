import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { EntitySchema } from '@arch-register/api-types/schemaContract';
import type { BrowserView } from '@arch-register/api-types/viewContract';
import { EntityBrowserEmbed } from './EntityBrowserEmbed';
import { entityBrowserEmbedConfigSchema } from './EntityBrowserEmbedCodec';

const mocks = vi.hoisted(() => ({
  schemas: [] as EntitySchema[],
  useEntityBrowserData: vi.fn(),
  EntityBrowserView: vi.fn(() => <div>Browser view</div>)
}));

vi.mock('../../../layouts/WorkspaceContext', () => ({
  useWorkspaceContext: () => ({
    workspaceSlug: 'workspace',
    schemas: mocks.schemas,
    relationSchemas: [],
    lifecycleStates: [],
    projects: []
  })
}));
vi.mock('../../../sections/entities/entityDrawer/useEntityDrawer', () => ({
  useEntityDrawer: () => ({ openEntityDrawer: vi.fn() })
}));
vi.mock('../../../sections/entities/components/useEntityBrowserData', () => ({
  useEntityBrowserData: mocks.useEntityBrowserData
}));
vi.mock('../../../sections/entities/components/EntityBrowserView', () => ({
  EntityBrowserView: mocks.EntityBrowserView
}));

const risk = { id: 'risk-id', name: 'Risk', fields: [] } as unknown as EntitySchema;
const control = { id: 'control-id', name: 'Control', fields: [] } as unknown as EntitySchema;
const renamedRisk = { ...risk, name: 'Renamed Risk' };

const config = entityBrowserEmbedConfigSchema.parse({
  q: '',
  conditions: [],
  sort: 'name',
  view: 'table',
  viewConfigs: {},
  schemaName: 'Risk'
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.schemas = [risk, control];
  mocks.useEntityBrowserData.mockReturnValue({ filtered: [], filteredCount: 0, isLoading: false });
});

describe('EntityBrowserEmbed schema binding', () => {
  test('scopes a seeded widget to the resolved schema', () => {
    renderToStaticMarkup(<EntityBrowserEmbed config={config} />);
    expect(mocks.useEntityBrowserData).toHaveBeenCalledWith(
      expect.objectContaining({ typeFilter: risk.id, enabled: true })
    );
    expect(mocks.EntityBrowserView).toHaveBeenCalled();
  });

  test.each<BrowserView>(['table', 'cards', 'tree', 'nested-map', 'compare-dates'])(
    'blocks the %s view when its named schema has been renamed',
    view => {
      mocks.schemas = [renamedRisk, control];
      const html = renderToStaticMarkup(<EntityBrowserEmbed config={{ ...config, view }} />);
      expect(html).toContain('Schema &#x27;Risk&#x27; not found');
      expect(mocks.useEntityBrowserData).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: false })
      );
      expect(mocks.EntityBrowserView).not.toHaveBeenCalled();
    }
  );

  test('allows intentionally unfiltered widgets', () => {
    renderToStaticMarkup(<EntityBrowserEmbed config={{ ...config, schemaName: undefined }} />);
    expect(mocks.useEntityBrowserData).toHaveBeenCalledWith(
      expect.objectContaining({ typeFilter: null, enabled: true })
    );
    expect(mocks.EntityBrowserView).toHaveBeenCalled();
  });

  test('blocks advanced queries when the configured schema is unavailable', () => {
    mocks.schemas = [renamedRisk, control];
    const advanced = entityBrowserEmbedConfigSchema.parse({
      ...config,
      entityQuery: { root: { kind: 'and', children: [] } }
    });
    renderToStaticMarkup(<EntityBrowserEmbed config={advanced} />);
    expect(mocks.useEntityBrowserData).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false })
    );
    expect(mocks.EntityBrowserView).not.toHaveBeenCalled();
  });

  test('honors an explicit schema id after a rename, including with advanced queries', () => {
    mocks.schemas = [renamedRisk, control];
    const rebound = entityBrowserEmbedConfigSchema.parse({
      ...config,
      conditions: [{ fieldId: '_schemaId', op: 'equals', value: risk.id }],
      entityQuery: { root: { kind: 'and', children: [] } }
    });
    renderToStaticMarkup(<EntityBrowserEmbed config={rebound} />);
    expect(mocks.useEntityBrowserData).toHaveBeenCalledWith(
      expect.objectContaining({
        typeFilter: risk.id,
        enabled: true,
        entityQuery: expect.objectContaining({ schemaId: risk.id })
      })
    );
    expect(mocks.EntityBrowserView).toHaveBeenCalled();
  });
});
