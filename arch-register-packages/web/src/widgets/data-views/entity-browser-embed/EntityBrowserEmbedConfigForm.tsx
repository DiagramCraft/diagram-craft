import { Checkbox } from '@diagram-craft/app-components/Checkbox';
import type { ConfigFormProps } from '../../shared/types';
import { useEffect, useMemo } from 'react';
import { TbChevronLeft, TbChevronRight } from 'react-icons/tb';
import { Button } from '@diagram-craft/app-components/Button';
import { NumberInput } from '@diagram-craft/app-components/NumberInput';
import { DateInput } from '@diagram-craft/app-components/DateInput';
import { Select } from '@diagram-craft/app-components/Select';
import { useMdxContext } from '../../../sections/markdown/MdxContext';
import { useWorkspaceContext } from '../../../layouts/WorkspaceContext';
import { EntityBrowserToolbar } from '../../../sections/entities/components/EntityBrowserToolbar';
import { EntityBrowserView } from '../../../sections/entities/components/EntityBrowserView';
import {
  stripEmptyGroups,
  withLiveSearchText
} from '../../../sections/entities/components/entityBrowserState';
import {
  getCompareDatesTargetDate,
  withCompareDatesTargetDate
} from '../../../sections/entities/components/compareDatesConfig';
import { useEntityBrowserLocalState } from '../../../sections/entities/components/useEntityBrowserLocalState';
import { useEntityBrowserData } from '../../../sections/entities/components/useEntityBrowserData';
import { useEntityBrowserPagination } from '../../../sections/entities/components/useEntityBrowserPagination';
import { LabeledSelect } from '../../../components/LabeledSelect';
import type { ColumnRenderConfig } from '@arch-register/api-types/viewContract';
import type { EntityBrowserEmbedConfig } from './EntityBrowserEmbedCodec';
import {
  buildEntityDisplayFields,
  DISPLAY_FIELD_VIEWS,
  filterDisplayFieldIdsForContext,
  getDisplayFieldIds,
  withColumnRenderers,
  withDisplayFieldIds,
  withoutDisplayFieldIds
} from '../../../sections/entities/components/entityDisplayFields';
import { resolveConfigVariables } from '../../../sections/dashboard/resolveSidebarVariableReferences';
import { EntityBrowserEmbedAdvancedConfig } from './EntityBrowserEmbedAdvancedConfig';
import { resolveMapOverlays } from '../../../sections/entities/components/mapOverlays';
import {
  resolveActiveViewConfig,
  resolveEmbedSchema,
  resolveEntityQuery,
  resolveSort
} from './EntityBrowserEmbedFieldResolution';
import { FormGroup } from '../../../components/FormGroup';
import { FormGrid } from '../../../components/FormGrid';
import { EmptyState } from '../../../components/EmptyState';
import styles from './EntityBrowserEmbedConfigForm.module.css';

type Props = ConfigFormProps<EntityBrowserEmbedConfig>;

export const EntityBrowserEmbedConfigForm = ({ config, onChange }: Props) => {
  const { projectId } = useMdxContext();
  const { workspaceSlug, schemas, relationSchemas, enums, lifecycleStates, projects } =
    useWorkspaceContext();

  const {
    activeViewConfig,
    conditions,
    entityQuery,
    ownerFilter,
    projectScope,
    q,
    setConditions,
    setEntityQuery,
    setActiveViewConfig,
    setProjectScope,
    setQ,
    setSort,
    setView,
    sort,
    statusFilter,
    typeFilter: conditionTypeFilter,
    view,
    viewConfigs
  } = useEntityBrowserLocalState({
    projectId,
    initial: {
      q: config.q,
      conditions: config.conditions,
      projectScope: config.projectScope,
      sort: config.sort,
      view: config.view,
      viewConfigs: config.viewConfigs,
      entityQuery: config.entityQuery ?? null
    }
  });

  useEffect(() => {
    onChange({
      q,
      conditions,
      sort,
      view,
      viewConfigs,
      projectScope,
      ...(entityQuery ? { entityQuery } : {}),
      ...(config.schemaName ? { schemaName: config.schemaName } : {}),
      ...(config.limit ? { limit: config.limit } : {}),
      ...(config.interactive ? { interactive: true } : {}),
      ...(config.overlays ? { overlays: config.overlays } : {}),
      ...(config.dimOwnerIds ? { dimOwnerIds: config.dimOwnerIds } : {})
    });
  }, [
    q,
    conditions,
    sort,
    view,
    viewConfigs,
    projectScope,
    entityQuery,
    config.schemaName,
    config.limit,
    config.interactive,
    config.overlays,
    config.dimOwnerIds,
    onChange
  ]);

  const { rootSchema, typeFilter, missingSchema } = resolveEmbedSchema(
    schemas,
    config.schemaName,
    conditionTypeFilter
  );
  // A seeded sort may name its field; resolve it to the live id so the preview sorts too.
  const effectiveSort = resolveSort(sort, rootSchema);

  // The stored query may carry field NAMES and `$variable` references that only make sense at
  // render time (see EntityBrowserEmbedFieldResolution.ts / resolveSidebarVariableReferences.ts).
  // The dialog has no sidebar, so preview against the resolved query with every variable empty -
  // an empty `in` is dropped as "no constraint" - rather than sending the raw query, which the
  // server rejects with a 400. The stored query is left untouched.
  const previewEntityQuery = useMemo(() => {
    if (!entityQuery) return null;
    const variables = Object.fromEntries(
      [...JSON.stringify(entityQuery).matchAll(/\$(\w+)/g)].map(([, name]) => [name!, ''])
    );
    return stripEmptyGroups(
      resolveEntityQuery(
        resolveConfigVariables(
          entityQuery as unknown as Record<string, unknown>,
          variables
        ) as typeof entityQuery,
        rootSchema,
        typeFilter,
        { schemas, relationSchemas }
      )
    );
  }, [entityQuery, rootSchema, typeFilter, schemas, relationSchemas]);
  // The tree and map send the query as-is (the server ignores `q` once an `entityQuery` is
  // present), so the search text has to be folded into it, as `useEntityBrowserData` does.
  const previewExecutionEntityQuery = useMemo(
    () => (previewEntityQuery ? withLiveSearchText(previewEntityQuery, q) : null),
    [previewEntityQuery, q]
  );

  // A seeded view config names its fields and schemas; resolve them to live ids (as the rendered
  // embed does) so the field controls, matrix column schema and map Hierarchy show the selected
  // values. Edits then save the resolved ids.
  const resolvedActiveViewConfig = useMemo(
    () => resolveActiveViewConfig(view, activeViewConfig, schemas, rootSchema),
    [view, activeViewConfig, schemas, rootSchema]
  );
  const mapOverlays = useMemo(
    () => (view === 'nested-map' ? resolveMapOverlays(config.overlays, rootSchema) : undefined),
    [view, config.overlays, rootSchema]
  );

  const displayFields = useMemo(
    () =>
      buildEntityDisplayFields(
        typeFilter ? schemas.filter(s => s.id === typeFilter) : schemas,
        !!projectId,
        null,
        entityQuery?.projections ?? []
      ),
    [schemas, typeFilter, projectId, entityQuery?.projections]
  );
  // Compare dates fetches its own data, so it needs the type scope as an explicit condition.
  const compareConditions = useMemo(
    () =>
      typeFilter && !conditions.some(c => c.fieldId === '_schemaId')
        ? [...conditions, { fieldId: '_schemaId', op: 'equals' as const, value: typeFilter }]
        : conditions,
    [conditions, typeFilter]
  );
  const fetchesOwnData = view === 'nested-map' || view === 'tree' || view === 'compare-dates';
  const displayView = DISPLAY_FIELD_VIEWS.has(view)
    ? (view as 'table' | 'cards' | 'tree' | 'relation-columns' | 'nested-map')
    : null;

  const isPagedBrowse = (view === 'table' || view === 'cards') && sort === 'name';
  const { goToNextPage, goToPreviousPage, handlePageSizeChange, pageIndex, pageSize } =
    useEntityBrowserPagination({
      isPagedBrowse,
      q,
      conditions,
      typeFilter,
      ownerFilter,
      statusFilter,
      projectId,
      projectScope,
      entityQuery: previewEntityQuery
    });

  const { filtered, filteredCount, isLoading, owners, schemaMap, sortOptions } =
    useEntityBrowserData({
      workspaceId: workspaceSlug,
      projectId,
      projectScope,
      schemas,
      q,
      conditions,
      typeFilter,
      ownerFilter,
      statusFilter,
      sort: effectiveSort,
      view,
      pageIndex,
      pageSize,
      activeViewConfig: resolvedActiveViewConfig,
      entityQuery: previewEntityQuery,
      enabled: !missingSchema
    });

  return (
    <div className={styles.body}>
      <FormGroup label="Options" supplementaryLabel="(optional)" variant="simple">
        <FormGrid>
          {(config.schemaName || missingSchema) && (
            <FormGrid.Row label="Entity type">
              <Select.Root
                aria-label="Entity type"
                value={rootSchema?.id ?? ''}
                placeholder="Select an entity type…"
                onChange={value => {
                  if (!value) return;
                  setConditions([
                    ...conditions.filter(c => c.fieldId !== '_schemaId' || c.op !== 'equals'),
                    { fieldId: '_schemaId', op: 'equals', value }
                  ]);
                }}
              >
                {schemas.map(schema => (
                  <Select.Item key={schema.id} value={schema.id}>
                    {schema.name}
                  </Select.Item>
                ))}
              </Select.Root>
            </FormGrid.Row>
          )}
          <FormGrid.Row label="Max rows">
            <NumberInput
              value={config.limit ?? ''}
              min={1}
              step={1}
              placeholder="All"
              style={{ width: '80px' }}
              onChange={value =>
                onChange({
                  ...config,
                  limit: value !== undefined && value >= 1 ? Math.floor(value) : undefined
                })
              }
            />
          </FormGrid.Row>
          {view === 'compare-dates' && (
            <FormGrid.Row label="Compare against">
              <DateInput
                value={getCompareDatesTargetDate(activeViewConfig) ?? ''}
                onChange={value =>
                  setActiveViewConfig(withCompareDatesTargetDate(activeViewConfig, value))
                }
              />
            </FormGrid.Row>
          )}
          {(view === 'table' || view === 'cards') && (
            <FormGrid.Row label="Search & pagination">
              <Checkbox
                value={config.interactive ?? false}
                onChange={value => onChange({ ...config, interactive: value ? true : undefined })}
              />
            </FormGrid.Row>
          )}
        </FormGrid>
      </FormGroup>
      <EntityBrowserEmbedAdvancedConfig config={config} onChange={onChange} />
      <EntityBrowserToolbar
        workspaceId={workspaceSlug}
        q={q}
        setQ={setQ}
        conditions={conditions}
        setConditions={setConditions}
        schemas={schemas}
        lifecycleStates={lifecycleStates}
        owners={owners}
        enums={enums}
        typeFilter={typeFilter}
        projectId={projectId}
        projectScope={projectScope}
        setProjectScope={setProjectScope}
        sort={effectiveSort}
        setSort={setSort}
        sortOptions={sortOptions}
        view={view}
        setView={setView}
        entityQuery={entityQuery}
        setEntityQuery={setEntityQuery}
        displayFields={displayView ? displayFields : undefined}
        selectedDisplayFieldIds={
          displayView
            ? filterDisplayFieldIdsForContext(
                getDisplayFieldIds(displayView, resolvedActiveViewConfig),
                !!projectId
              )
            : undefined
        }
        onDisplayFieldsChange={
          displayView
            ? ids => setActiveViewConfig(withDisplayFieldIds(resolvedActiveViewConfig, ids))
            : undefined
        }
        columnRenderers={
          view === 'table'
            ? (
                resolvedActiveViewConfig as {
                  columnRenderers?: Record<string, ColumnRenderConfig>;
                } | null
              )?.columnRenderers
            : undefined
        }
        onColumnRenderersChange={
          view === 'table'
            ? renderers =>
                setActiveViewConfig(withColumnRenderers(resolvedActiveViewConfig, renderers))
            : undefined
        }
        onDisplayFieldsReset={
          displayView
            ? () => setActiveViewConfig(withoutDisplayFieldIds(resolvedActiveViewConfig))
            : undefined
        }
      />
      <div className={styles.viewArea}>
        {missingSchema ? (
          <EmptyState compact title={`Schema '${missingSchema}' not found`} />
        ) : (
          <EntityBrowserView
            view={view}
            rows={filtered}
            schemaMap={schemaMap}
            schemas={schemas}
            relationSchemas={relationSchemas}
            lifecycleStates={lifecycleStates}
            projects={projects}
            workspaceId={workspaceSlug}
            projectId={projectId}
            projectScope={projectScope}
            q={q}
            typeFilter={typeFilter}
            ownerFilter={ownerFilter}
            statusFilter={statusFilter}
            activeViewConfig={resolvedActiveViewConfig}
            diffTargetDate={getCompareDatesTargetDate(activeViewConfig)}
            // The map, tree and date comparison fetch their own data, so they need the resolved
            // query and conditions.
            conditions={
              view === 'compare-dates' ? compareConditions : fetchesOwnData ? conditions : undefined
            }
            entityQuery={fetchesOwnData ? previewEntityQuery : undefined}
            executionEntityQuery={fetchesOwnData ? previewExecutionEntityQuery : undefined}
            mapOverlays={mapOverlays}
            mapDimOwnerIds={config.dimOwnerIds}
            sort={effectiveSort}
            onSortChange={setSort}
            displayFields={displayFields}
            isLoading={isLoading}
            mode={{ kind: 'configure', onConfigChange: setActiveViewConfig }}
          />
        )}
      </div>
      {isPagedBrowse && !missingSchema && (
        <div className={styles.pagination}>
          <LabeledSelect
            label="Page Size"
            variant={'secondary'}
            value={String(pageSize)}
            onChange={handlePageSizeChange}
            options={[
              { value: '25', label: '25' },
              { value: '50', label: '50' },
              { value: '100', label: '100' },
              { value: '200', label: '200' }
            ]}
          />
          <div style={{ marginLeft: 'auto' }}>
            <Button
              size="sm"
              variant="secondary"
              icon={<TbChevronLeft size={12} />}
              disabled={pageIndex === 0}
              onClick={goToPreviousPage}
            >
              Prev
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<TbChevronRight size={12} />}
              disabled={filteredCount < pageSize}
              onClick={goToNextPage}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
