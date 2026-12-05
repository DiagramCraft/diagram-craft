import { parseSearchWith, stringifySearchWith } from '@tanstack/react-router';
import { describe, expect, it } from 'vitest';
import {
  validateEntityDetailSearch,
  validateEntitySearch,
  validateLegacySettingsSearch,
  validateModelOverviewSearch,
  validateMarkdownSearch,
  validateProjectSearch,
  validateRelationSearch,
  validateSearchSearch,
  validateSettingsSearch,
  validateWorkspaceContentSearch
} from './searchParams';

describe('validateWorkspaceContentSearch', () => {
  it('accepts content filter state and excludes folder selection from search', () => {
    expect(
      validateWorkspaceContentSearch({
        contentFolder: 'docs/guides',
        contentQuery: 'api',
        contentView: 'list'
      })
    ).toEqual({ contentQuery: 'api', contentView: 'list' });
  });

  it('drops invalid content filter state', () => {
    expect(validateWorkspaceContentSearch({ contentQuery: 123, contentView: 'table' })).toEqual({
      contentQuery: undefined,
      contentView: undefined
    });
  });
});

describe('validateEntityDetailSearch', () => {
  it('accepts reloadable entity tabs, including dynamic per-schema detail-layout tab ids', () => {
    expect(
      validateEntityDetailSearch({
        tab: 'topology',
        contentFolder: 'Operations',
        contentQuery: 'guide',
        contentView: 'list'
      })
    ).toEqual({
      tab: 'topology',
      contentQuery: 'guide',
      contentView: 'list'
    });
    // Schema-defined detail-layout tabs use arbitrary ids, so any string tab value is accepted.
    expect(
      validateEntityDetailSearch({
        tab: 'tab-4f3c2b1a',
        contentFolder: 'legacy',
        contentView: 'kanban'
      })
    ).toEqual({
      tab: 'tab-4f3c2b1a',
      contentQuery: undefined,
      contentView: undefined
    });
    expect(validateEntityDetailSearch({ tab: 123 })).toEqual({
      tab: undefined,
      contentQuery: undefined,
      contentView: undefined
    });
    expect(validateEntityDetailSearch({ tab: 'discussions' })).toEqual({
      tab: 'discussions',
      contentQuery: undefined,
      contentView: undefined
    });
    expect(validateEntityDetailSearch({ tab: 'future-plans' })).toEqual({
      tab: 'future-plans',
      contentQuery: undefined,
      contentView: undefined
    });
  });

  it('accepts API catalog filters and validates its page number', () => {
    expect(
      validateEntityDetailSearch({
        tab: 'api',
        apiQ: 'listPets',
        apiResource: '/pets',
        apiAction: 'get',
        apiTag: 'pets',
        apiDeprecated: 'false',
        apiPage: '2',
        apiArtifactId: 'artifact-1',
        apiRevisionId: 'revision-2'
      })
    ).toMatchObject({
      tab: 'api',
      apiQ: 'listPets',
      apiResource: '/pets',
      apiAction: 'get',
      apiTag: 'pets',
      apiDeprecated: 'false',
      apiPage: 2,
      apiArtifactId: 'artifact-1',
      apiRevisionId: 'revision-2'
    });

    expect(
      validateEntityDetailSearch({ tab: 'api', apiDeprecated: 'maybe', apiPage: '0' })
    ).toMatchObject({
      tab: 'api',
      apiDeprecated: undefined,
      apiPage: undefined
    });
  });
});

describe('validateRelationSearch', () => {
  it('accepts relation browser state and drops invalid values independently', () => {
    expect(
      validateRelationSearch({
        viewId: 'view-1',
        viewMode: 'graph',
        entityQuery: '{"root_kind":"relation"}',
        edgeLabelFieldId: 123,
        edgeColorFieldId: 'field-color',
        ignored: 'value'
      })
    ).toEqual({
      viewId: 'view-1',
      viewMode: 'graph',
      entityQuery: '{"root_kind":"relation"}',
      edgeLabelFieldId: undefined,
      edgeColorFieldId: 'field-color'
    });
  });
});

describe('validateSearchSearch', () => {
  it('accepts search categories and rejects unknown categories', () => {
    expect(validateSearchSearch({ q: 'api', category: 'entities' })).toEqual({
      q: 'api',
      category: 'entities'
    });
    expect(validateSearchSearch({ q: 'api', category: 'unknown' })).toEqual({
      q: 'api',
      category: undefined
    });
  });

  describe('through URL parsing', () => {
    const parse = parseSearchWith(JSON.parse);
    const stringify = stringifySearchWith(JSON.stringify, JSON.parse);
    const fromUrl = (search: string) => validateSearchSearch(parse(search));

    it.each([
      ['?q=123', '123'],
      ['?q=true', 'true'],
      ['?q=hello', 'hello'],
      ['?q=%22123%22', '123']
    ])('%s yields the literal query text', (search, expected) => {
      expect(fromUrl(search).q).toBe(expected);
    });

    it('keeps router-generated links and category validation working', () => {
      expect(fromUrl(stringify({ q: '123', category: 'wiki' }))).toEqual({
        q: '123',
        category: 'wiki'
      });
      expect(fromUrl('?q=123&category=nope')).toEqual({ q: '123', category: undefined });
    });
  });
});

describe('validateEntitySearch', () => {
  it('preserves a structured entity query URL parameter', () => {
    const entityQuery = JSON.stringify({
      schemaId: 'component',
      root: { kind: 'and', children: [] }
    });

    expect(validateEntitySearch({ entityQuery }).entityQuery).toBe(entityQuery);
  });

  it('accepts a baselineId', () => {
    expect(validateEntitySearch({ baselineId: 'baseline-1' }).baselineId).toBe('baseline-1');
  });

  it('parses entity browser search params used by saved views', () => {
    expect(
      validateEntitySearch({
        type: 'application',
        status: 'production',
        owner: 'Platform Engineering',
        q: 'auth',
        viewId: 'view-123',
        viewMode: 'graph',
        sort: 'owner',
        projectScope: 'all',
        viewConfigs:
          '{"radar":{"schemaId":"application"},"timeline":{"groupBy":"owner"},"nested-map":{"levels":2},"relation-columns":{"leftDepth":2,"rightDepth":1,"relationFieldNames":["Depends On"]}}'
      })
    ).toEqual({
      type: 'application',
      status: 'production',
      owner: 'Platform Engineering',
      q: 'auth',
      viewId: 'view-123',
      viewMode: 'graph',
      sort: 'owner',
      projectScope: 'all',
      viewConfigs:
        '{"radar":{"schemaId":"application"},"timeline":{"groupBy":"owner"},"nested-map":{"levels":2},"relation-columns":{"leftDepth":2,"rightDepth":1,"relationFieldNames":["Depends On"]}}',
      filters: undefined
    });
  });

  it('drops invalid optional values', () => {
    expect(
      validateEntitySearch({
        type: 123,
        viewMode: 'kanban'
      })
    ).toEqual({
      type: undefined,
      status: undefined,
      owner: undefined,
      q: undefined,
      viewId: undefined,
      viewMode: undefined,
      sort: undefined,
      projectScope: undefined,
      viewConfigs: undefined,
      filters: undefined
    });
  });
});

describe('validateProjectSearch', () => {
  it('parses shared entity browser state on project routes', () => {
    expect(
      validateProjectSearch({
        tab: 'projects',
        section: 'entities',
        folder: 'legacy-folder',
        q: 'auth',
        viewMode: 'timeline',
        sort: 'date:goLive',
        projectScope: 'project',
        filters: '[{"fieldId":"_schemaId","op":"equals","value":"application"}]',
        contentQuery: 'diagram',
        contentView: 'list'
      })
    ).toEqual({
      tab: 'projects',
      section: 'entities',
      dialog: undefined,
      type: undefined,
      status: undefined,
      owner: undefined,
      q: 'auth',
      viewId: undefined,
      viewMode: 'timeline',
      sort: 'date:goLive',
      projectScope: 'project',
      viewConfigs: undefined,
      filters: '[{"fieldId":"_schemaId","op":"equals","value":"application"}]',
      contentQuery: 'diagram',
      contentView: 'list'
    });
  });

  it('accepts a valid assessmentTab and rejects unknown ones', () => {
    expect(
      validateProjectSearch({ assessmentId: 'a1', assessmentTab: 'discussion' })
    ).toMatchObject({
      assessmentId: 'a1',
      assessmentTab: 'discussion'
    });
    expect(validateProjectSearch({ assessmentTab: 'bogus' })).toMatchObject({
      assessmentTab: undefined
    });
  });
});

describe('validateSettingsSearch', () => {
  it('keeps both audit dates and validates settings enums', () => {
    expect(
      validateSettingsSearch({
        auditEntityType: 'application',
        auditOperation: 'update',
        auditStartDate: '2026-01-01T00:00:00.000Z',
        auditEndDate: '2026-01-31T00:00:00.000Z',
        analyticsView: 'stale',
        section: 'audit'
      })
    ).toEqual({
      auditEntityType: 'application',
      auditOperation: 'update',
      auditStartDate: '2026-01-01T00:00:00.000Z',
      auditEndDate: '2026-01-31T00:00:00.000Z',
      analyticsView: 'stale'
    });
  });

  it('retains legacy settings section support while dropping invalid values', () => {
    expect(
      validateLegacySettingsSearch({
        section: 'audit',
        auditOperation: 'unknown',
        auditStartDate: 123
      })
    ).toMatchObject({
      section: 'audit',
      auditOperation: undefined,
      auditStartDate: undefined
    });
  });
});

describe('validateMarkdownSearch', () => {
  it('parses markdown screen params', () => {
    expect(
      validateMarkdownSearch({
        mode: 'preview',
        panel: 'history',
        revisionId: 'rev-123'
      })
    ).toEqual({
      mode: 'preview',
      panel: 'history',
      revisionId: 'rev-123',
      historyMode: undefined,
      compareMode: undefined
    });
  });

  it('parses the present slide number', () => {
    expect(validateMarkdownSearch({ present: '3' }).present).toBe(3);
    expect(validateMarkdownSearch({ present: '0' }).present).toBeUndefined();
  });

  it('parses compare-to-current params', () => {
    expect(
      validateMarkdownSearch({
        panel: 'history',
        revisionId: 'rev-3',
        historyMode: 'compare',
        compareMode: 'to-current'
      })
    ).toEqual({
      mode: undefined,
      panel: 'history',
      revisionId: 'rev-3',
      historyMode: 'compare',
      compareMode: 'to-current'
    });
  });

  it('parses changes-in-version params', () => {
    expect(
      validateMarkdownSearch({
        panel: 'history',
        revisionId: 'rev-3',
        historyMode: 'compare',
        compareMode: 'changes-in-version'
      })
    ).toEqual({
      mode: undefined,
      panel: 'history',
      revisionId: 'rev-3',
      historyMode: 'compare',
      compareMode: 'changes-in-version'
    });
  });

  it('drops invalid historyMode and compareMode values', () => {
    expect(
      validateMarkdownSearch({
        historyMode: 'audit',
        compareMode: 'diff'
      })
    ).toEqual({
      mode: undefined,
      panel: undefined,
      revisionId: undefined,
      historyMode: undefined,
      compareMode: undefined
    });
  });
});

describe('validateModelOverviewSearch', () => {
  it('parses valid model overview params and omits defaults', () => {
    expect(
      validateModelOverviewSearch({
        layout: 'force',
        horizontalSpacing: '240',
        verticalSpacing: '120',
        iterations: '450',
        springStrength: '0.8',
        repulsionStrength: '1.6',
        idealEdgeLength: '220',
        crossingMinimizationIterations: '10'
      })
    ).toEqual({
      layout: 'force',
      horizontalSpacing: 240,
      verticalSpacing: 120,
      iterations: 450,
      springStrength: 0.8,
      repulsionStrength: 1.6,
      idealEdgeLength: 220,
      crossingMinimizationIterations: undefined
    });
  });

  it('drops invalid model overview params', () => {
    expect(
      validateModelOverviewSearch({
        layout: 'grid',
        horizontalSpacing: '49',
        verticalSpacing: 'wide',
        iterations: '55.5',
        springStrength: '0.05',
        repulsionStrength: '8',
        idealEdgeLength: '40',
        crossingMinimizationIterations: '0'
      })
    ).toEqual({
      layout: undefined,
      horizontalSpacing: undefined,
      verticalSpacing: undefined,
      iterations: undefined,
      springStrength: undefined,
      repulsionStrength: undefined,
      idealEdgeLength: undefined,
      crossingMinimizationIterations: undefined
    });
  });

  it('drops the default hierarchy layout marker', () => {
    expect(
      validateModelOverviewSearch({
        layout: 'hierarchy',
        horizontalSpacing: '200',
        verticalSpacing: 108,
        crossingMinimizationIterations: '10',
        iterations: 300,
        springStrength: '0.5',
        repulsionStrength: 1,
        idealEdgeLength: '160',
        typedRelationMode: 'entity'
      })
    ).toEqual({
      layout: undefined,
      horizontalSpacing: undefined,
      verticalSpacing: undefined,
      iterations: undefined,
      springStrength: undefined,
      repulsionStrength: undefined,
      idealEdgeLength: undefined,
      crossingMinimizationIterations: undefined
    });
  });
});
