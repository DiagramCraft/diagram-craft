import { useState, useCallback, useEffect, useMemo } from 'react';
import { Dialog } from '@diagram-craft/app-components/Dialog';
import { FormElement } from '@diagram-craft/app-components/FormElement';
import { TextInput } from '@diagram-craft/app-components/TextInput';
import { TextArea } from '@diagram-craft/app-components/TextArea';
import { Select } from '@diagram-craft/app-components/Select';
import { Checkbox } from '@diagram-craft/app-components/Checkbox';
import { DeleteConfirmationDialog } from '@diagram-craft/app-components/DeleteConfirmationDialog';
import type { ColumnRenderConfig } from '@arch-register/api-types/viewContract';
import { Pagination } from '../../../components/Pagination';
import type { WorkspaceTeam } from '@arch-register/api-types/workspaceConfigContract';
import { useWorkspaceContext } from '../../../layouts/WorkspaceContext';
import { useEntityDrawer } from '../entityDrawer/useEntityDrawer';
import { BulkEditToolbar } from './BulkEditToolbar';
import { EntityGrid } from './EntityGrid';
import { CloneEntityDialog } from './CloneEntityDialog';
import {
  buildEntityQueryFromBrowserFilters,
  hasFacetConditions,
  isEntityInProject,
  withLiveSearchText,
  type BrowserEntityRecord,
  type ProjectBrowserContext
} from './entityBrowserState';
import { EntityBrowserView } from './EntityBrowserView';
import { EntityBrowserToolbar } from './EntityBrowserToolbar';
import { useEntityBrowserData } from './useEntityBrowserData';
import { useEntityBrowserEntityActions } from './useEntityBrowserEntityActions';
import { useEntityBrowserPagination } from './useEntityBrowserPagination';
import { useEntityBrowserSearchState } from './useEntityBrowserSearchState';
import { useEntityBrowserSelection } from './useEntityBrowserSelection';
import { resolveJoinAssessmentId, useJoinedAssessment } from './useJoinedAssessment';
import { TimelineStrip, type AsOfMarker } from '../../../components/timeline/TimelineStrip';
import { EmptyState } from '../../../components/EmptyState';
import styles from './EntityBrowser.module.css';
import {
  buildEntityDisplayFields,
  DISPLAY_FIELD_VIEWS,
  filterDisplayFieldIdsForContext,
  getDisplayFieldIds,
  withColumnRenderers,
  withDisplayFieldIds,
  withoutDisplayFieldIds
} from './entityDisplayFields';
import { CollectionPickerDialog } from './CollectionPickerDialog';
import { MergeWizardDialog } from './MergeWizardDialog';
import { useTimelineMarkers } from '../../../hooks/useEntities';

type EntityBrowserProps = {
  projectContext?: ProjectBrowserContext;
  onCountChange?: (count: number) => void;
  timelineMarkers?: AsOfMarker[];
  onFirstFilteredSchemaIdChange?: (schemaId: string | null) => void;
  /** In table view, clicking a row opens the entity page rather than the drawer. */
  tableRowOpensEntityPage?: boolean;
  /** Spreadsheet-style editing, switched on from the host's menu while `onGridAvailableChange` reports true. */
  gridMode?: boolean;
  onGridModeChange?: (gridMode: boolean) => void;
  onGridAvailableChange?: (available: boolean) => void;
};

export const SaveViewDialog = ({
  open,
  onClose,
  onSave,
  scopeOptions,
  defaultScope,
  showAdminOption,
  adminOptionLabel = 'Pin as shared view (managed by admins)'
}: {
  open: boolean;
  onClose: () => void;
  onSave: (
    name: string,
    description: string,
    scope: 'workspace' | 'project',
    isAdminView: boolean
  ) => void;
  scopeOptions?: Array<{ value: 'workspace' | 'project'; label: string }>;
  defaultScope?: 'workspace' | 'project';
  showAdminOption?: boolean;
  adminOptionLabel?: string;
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isAdminView, setIsAdminView] = useState(false);
  const resolvedDefaultScope =
    scopeOptions?.find(option => option.value === defaultScope)?.value ??
    scopeOptions?.[0]?.value ??
    defaultScope ??
    'workspace';
  const [scope, setScope] = useState<'workspace' | 'project'>(resolvedDefaultScope);

  useEffect(() => {
    if (open) {
      setScope(resolvedDefaultScope);
      setIsAdminView(false);
    }
  }, [open, resolvedDefaultScope]);

  const handleSave = () => {
    onSave(name, description, scope, isAdminView);
    setName('');
    setDescription('');
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Save current view as"
      sub="Save your current filters and view configuration to access them quickly later."
      buttons={[
        { label: 'Cancel', type: 'secondary', onClick: onClose },
        { label: 'Save view', type: 'default', onClick: handleSave, disabled: !name.trim() }
      ]}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <FormElement label="Name" required>
          <TextInput
            value={name}
            onChange={v => setName(v ?? '')}
            placeholder="e.g. Production components"
            autoFocus
          />
        </FormElement>
        <FormElement label="Description" required={false}>
          <TextArea
            value={description}
            onChange={v => setDescription(v ?? '')}
            placeholder="What this view shows…"
          />
        </FormElement>
        {scopeOptions != null && scopeOptions.length > 1 && (
          <FormElement label="Save to" required>
            <Select.Root
              value={scope}
              onChange={value =>
                setScope((value as 'workspace' | 'project') ?? resolvedDefaultScope)
              }
            >
              {scopeOptions.map(option => (
                <Select.Item key={option.value} value={option.value}>
                  {option.label}
                </Select.Item>
              ))}
            </Select.Root>
          </FormElement>
        )}
        {showAdminOption && (
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              cursor: 'pointer',
              userSelect: 'none'
            }}
          >
            <Checkbox value={isAdminView} onChange={v => setIsAdminView(v ?? false)} />
            <span>{adminOptionLabel}</span>
          </label>
        )}
      </div>
    </Dialog>
  );
};

export const EditViewDialog = ({
  open,
  currentName,
  currentDescription,
  onSave,
  onCancel
}: {
  open: boolean;
  currentName: string;
  currentDescription: string | null;
  onSave: (name: string, description: string) => void;
  onCancel: () => void;
}) => {
  const [name, setName] = useState(currentName);
  const [description, setDescription] = useState(currentDescription ?? '');

  useEffect(() => {
    if (open) {
      setName(currentName);
      setDescription(currentDescription ?? '');
    }
  }, [open, currentName, currentDescription]);

  const handleSave = () => {
    onSave(name.trim(), description);
  };

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title="Edit view"
      buttons={[
        { label: 'Cancel', type: 'secondary', onClick: onCancel },
        { label: 'Save', type: 'default', onClick: handleSave, disabled: !name.trim() }
      ]}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <FormElement label="Name" required>
          <TextInput
            value={name}
            onChange={v => setName(v ?? '')}
            placeholder="e.g. Production components"
            autoFocus
          />
        </FormElement>
        <FormElement label="Description" required={false}>
          <TextArea
            value={description}
            onChange={v => setDescription(v ?? '')}
            placeholder="What this view shows…"
          />
        </FormElement>
      </div>
    </Dialog>
  );
};

export const EntityBrowser = ({
  projectContext,
  onCountChange,
  timelineMarkers,
  onFirstFilteredSchemaIdChange,
  tableRowOpensEntityPage,
  gridMode = false,
  onGridModeChange,
  onGridAvailableChange
}: EntityBrowserProps) => {
  const { openEntityDrawer } = useEntityDrawer();
  const {
    workspaceSlug,
    schemas,
    relationSchemas,
    enums,
    lifecycleStates,
    teams,
    currencies,
    projects
  } = useWorkspaceContext();
  const workspaceId = workspaceSlug;
  const projectId = projectContext?.project.id;
  const {
    asOf,
    includePlannedChanges,
    setAsOf,
    clearAsOf,
    setIncludePlannedChanges,
    conditions,
    entityQuery,
    activeViewConfig,
    collectionId,
    joinAssessmentId,
    ownerFilter,
    projectScope,
    q,
    setConditions,
    setActiveViewConfig,
    setEntityQuery,
    setJoinAssessmentId,
    setProjectScope,
    setQ,
    setSort,
    setView,
    pathWalkSelection,
    setPathWalk,
    sort,
    statusFilter,
    typeFilter,
    view
  } = useEntityBrowserSearchState({
    workspaceSlug,
    projectId
  });
  const [assessmentPickerOpen, setAssessmentPickerOpen] = useState(false);
  const {
    options: joinOptions,
    joined,
    responsesByEntity,
    isLoading: assessmentsLoading,
    isReady: assessmentsReady
  } = useJoinedAssessment(
    workspaceId,
    joinAssessmentId,
    projectId,
    projects,
    assessmentPickerOpen || joinAssessmentId != null
  );
  const effectiveJoinAssessmentId = resolveJoinAssessmentId(
    joinAssessmentId,
    joinOptions,
    projectId
  );

  const baseEntityQuery =
    entityQuery ??
    (hasFacetConditions(conditions)
      ? buildEntityQueryFromBrowserFilters({
          typeFilter,
          conditions,
          joinAssessmentId: effectiveJoinAssessmentId
        })
      : null);
  const executionEntityQuery = baseEntityQuery ? withLiveSearchText(baseEntityQuery, q) : null;
  const effectiveProjectScope = asOf && projectId ? 'project' : projectScope;
  const effectiveIncludePlannedChanges = projectId ? true : includePlannedChanges;

  useEffect(() => {
    if (projectId && assessmentsReady && joinAssessmentId && !effectiveJoinAssessmentId) {
      setJoinAssessmentId(null);
    }
  }, [
    assessmentsReady,
    effectiveJoinAssessmentId,
    joinAssessmentId,
    projectId,
    setJoinAssessmentId
  ]);
  const readOnly = !!asOf && !collectionId && view !== 'compare-dates';
  const [tlOpen, setTlOpen] = useState(!!asOf && !collectionId);
  const [includeOverdueChanges, setIncludeOverdueChanges] = useState(false);
  useEffect(() => {
    if (asOf && !collectionId) setTlOpen(true);
  }, [asOf, collectionId]);
  useEffect(() => {
    if (view === 'compare-dates' && !collectionId) setTlOpen(true);
  }, [view, collectionId]);
  const { data: fetchedTimelineMarkers = [] } = useTimelineMarkers(
    workspaceId,
    !projectId && !collectionId && (tlOpen || !!asOf)
  );
  const resolvedTimelineMarkers = timelineMarkers ?? fetchedTimelineMarkers;
  const [collectionTarget, setCollectionTarget] = useState<BrowserEntityRecord | null>(null);
  const isPagedBrowse = (view === 'table' || view === 'cards') && sort === 'name';
  const { goToNextPage, goToPreviousPage, handlePageSizeChange, pageIndex, pageSize } =
    useEntityBrowserPagination({
      isPagedBrowse,
      q,
      conditions,
      entityQuery,
      typeFilter,
      ownerFilter,
      statusFilter,
      projectId,
      collectionId,
      projectScope,
      asOf,
      includePlannedChanges: effectiveIncludePlannedChanges
    });
  const {
    activeDateField,
    dateFields,
    entities,
    filtered,
    filteredCount,
    isLoading,
    owners,
    schemaMap,
    sortOptions
  } = useEntityBrowserData({
    workspaceId,
    projectId,
    collectionId,
    projectScope,
    schemas,
    q,
    conditions,
    entityQuery: executionEntityQuery,
    joinAssessmentId: effectiveJoinAssessmentId,
    typeFilter,
    ownerFilter,
    statusFilter,
    sort,
    view,
    pageIndex,
    pageSize,
    asOf,
    includePlannedChanges: effectiveIncludePlannedChanges,
    activeViewConfig,
    onCountChange
  });

  useEffect(() => {
    onFirstFilteredSchemaIdChange?.(filtered[0]?._schema.id ?? null);
  }, [filtered, onFirstFilteredSchemaIdChange]);

  const navigateToEntity = useCallback(
    (entityId: string) => {
      openEntityDrawer(entityId);
    },
    [openEntityDrawer]
  );

  const focusEntity = useCallback(
    (entityId: string) => {
      const baseQuery = executionEntityQuery ?? {
        root: { kind: 'and' as const, children: [] }
      };
      setEntityQuery({
        ...baseQuery,
        root_kind: 'entity',
        schemaId: undefined,
        root: {
          kind: 'predicate',
          path: [],
          fieldId: '_id',
          op: 'equals',
          value: entityId
        }
      });
    },
    [executionEntityQuery, setEntityQuery]
  );

  const {
    cloneTarget,
    confirmCloneEntity,
    setCloneTarget,
    confirmDeleteEntity,
    deleteTarget: hookDeleteTarget,
    handleCloneEntity,
    handleDeleteEntity,
    setDeleteTarget: setHookDeleteTarget,
    mergeSource,
    handleMergeEntity,
    setMergeSource
  } = useEntityBrowserEntityActions({
    workspaceId,
    onNavigateToEntity: navigateToEntity,
    projectId
  });
  const {
    addFieldRow,
    approvalRequiredCount,
    availableFields,
    clearSelection,
    fieldRows,
    handleConfirm,
    handleSelectAll,
    handleSelectRow,
    removeFieldRow,
    result,
    selectedEntities,
    selectedIds,
    setStep,
    step,
    updateFieldRow
  } = useEntityBrowserSelection({
    workspaceId,
    entities,
    filtered,
    filteredCount,
    schemaMap
  });

  const selectedSchema = typeFilter != null ? (schemaMap.get(typeFilter)?.schema ?? null) : null;
  // Spreadsheet-style editing needs one schema so that the columns are that schema's fields
  const canEditGrid =
    view === 'table' && !readOnly && !projectContext && !asOf && selectedSchema != null;
  const gridActive = gridMode && canEditGrid;
  useEffect(() => {
    onGridAvailableChange?.(canEditGrid);
  }, [canEditGrid, onGridAvailableChange]);

  useEffect(() => {
    if (!sort.startsWith('date:')) return;
    const fieldId = sort.slice(5);
    if (view !== 'table' || !dateFields.some(field => field.id === fieldId)) {
      setSort('name', true);
    }
  }, [dateFields, sort, view, setSort]);
  const dateBrowserEnabled = view === 'table' && selectedSchema != null && dateFields.length > 0;

  useEffect(() => {
    clearSelection();
  }, [clearSelection]);

  const linkedEntityIds = useMemo(
    () =>
      projectContext
        ? filtered
            .filter(entity => isEntityInProject(entity, projectContext.project.id))
            .map(entity => entity._uid)
        : undefined,
    [filtered, projectContext]
  );
  const displayFieldSchemas = useMemo(
    () => (typeFilter ? schemas.filter(schema => schema.id === typeFilter) : schemas),
    [schemas, typeFilter]
  );
  const joinedAssessmentContext = useMemo(
    () => (joined ? { assessment: joined.assessment, enums } : null),
    [joined, enums]
  );
  const displayFields = useMemo(
    () =>
      buildEntityDisplayFields(
        displayFieldSchemas,
        !!projectContext,
        joinedAssessmentContext,
        entityQuery?.projections ?? []
      ),
    [displayFieldSchemas, entityQuery?.projections, projectContext, joinedAssessmentContext]
  );
  const displayView = DISPLAY_FIELD_VIEWS.has(view)
    ? (view as 'table' | 'cards' | 'tree' | 'relation-columns' | 'nested-map')
    : null;
  const selectedDisplayFieldIds = displayView
    ? filterDisplayFieldIdsForContext(
        getDisplayFieldIds(displayView, activeViewConfig),
        projectContext != null
      )
    : undefined;
  const joinedRows = useMemo<BrowserEntityRecord[]>(() => {
    if (!joined) return filtered;
    return filtered.map(row => ({ ...row, _assessment: responsesByEntity.get(row._uid) ?? null }));
  }, [filtered, joined, responsesByEntity]);

  return (
    <>
      <EntityBrowserToolbar
        workspaceId={workspaceId}
        q={q}
        setQ={setQ}
        conditions={conditions}
        setConditions={setConditions}
        entityQuery={entityQuery ?? null}
        setEntityQuery={setEntityQuery}
        schemas={schemas}
        lifecycleStates={lifecycleStates}
        owners={owners}
        enums={enums}
        typeFilter={typeFilter}
        projectId={projectId}
        projectScope={projectScope}
        setProjectScope={setProjectScope}
        sort={sort}
        setSort={setSort}
        sortOptions={sortOptions}
        view={view}
        setView={setView}
        readOnly={readOnly}
        tlOpen={tlOpen}
        onToggleTimeline={collectionId ? undefined : () => setTlOpen(o => !o)}
        asOf={collectionId ? undefined : asOf}
        allowedViews={
          collectionId
            ? [
                { value: 'table', label: 'Table' },
                { value: 'cards', label: 'Cards' }
              ]
            : undefined
        }
        displayFields={displayView && !readOnly ? displayFields : undefined}
        selectedDisplayFieldIds={!readOnly ? selectedDisplayFieldIds : undefined}
        onDisplayFieldsChange={
          displayView && !readOnly
            ? fieldIds => setActiveViewConfig(withDisplayFieldIds(activeViewConfig, fieldIds))
            : undefined
        }
        columnRenderers={
          view === 'table' && !readOnly
            ? (activeViewConfig as { columnRenderers?: Record<string, ColumnRenderConfig> } | null)
                ?.columnRenderers
            : undefined
        }
        onColumnRenderersChange={
          view === 'table' && !readOnly
            ? renderers => setActiveViewConfig(withColumnRenderers(activeViewConfig, renderers))
            : undefined
        }
        onDisplayFieldsReset={
          displayView && !readOnly
            ? () => setActiveViewConfig(withoutDisplayFieldIds(activeViewConfig))
            : undefined
        }
        joinOptions={joinOptions}
        joinAssessmentId={effectiveJoinAssessmentId}
        onJoinAssessmentChange={setJoinAssessmentId}
        joinedAssessment={joined?.assessment}
        assessmentsLoading={assessmentsLoading}
        assessmentsReady={assessmentsReady}
        onAssessmentPickerOpenChange={setAssessmentPickerOpen}
      />
      {!collectionId && tlOpen && (
        <TimelineStrip
          markers={resolvedTimelineMarkers}
          selectedDate={asOf}
          onSelect={setAsOf}
          onClear={clearAsOf}
          onClose={() => setTlOpen(false)}
          includePlannedChanges={projectId ? undefined : includePlannedChanges}
          onToggleIncludePlannedChanges={projectId ? undefined : setIncludePlannedChanges}
          includeOverdueChanges={includeOverdueChanges}
          onToggleIncludeOverdueChanges={
            view === 'compare-dates' ? setIncludeOverdueChanges : undefined
          }
          disablePlannedTogglesForPast={view === 'compare-dates'}
        />
      )}

      {(view === 'table' || view === 'cards') && filtered.length === 0 ? (
        <EmptyState title="No entities found" subtitle="Try adjusting your search or filters." />
      ) : (
        <>
          {view === 'table' && !readOnly && selectedIds.size > 0 && (
            <BulkEditToolbar
              workspaceId={workspaceId}
              count={selectedIds.size}
              selectedEntities={selectedEntities}
              approvalRequiredCount={approvalRequiredCount}
              fieldRows={fieldRows}
              availableFields={availableFields}
              step={step}
              result={result}
              lifecycleStates={lifecycleStates}
              teams={teams as WorkspaceTeam[]}
              currencyOptions={currencies.currencies}
              defaultCurrency={currencies.default_currency}
              addFieldRow={addFieldRow}
              updateFieldRow={updateFieldRow}
              removeFieldRow={removeFieldRow}
              setStep={setStep}
              onClear={clearSelection}
              onConfirm={handleConfirm}
            />
          )}
          {gridActive && selectedSchema ? (
            <EntityGrid
              workspaceId={workspaceId}
              schema={selectedSchema}
              rows={joinedRows}
              schemaMap={schemaMap}
              schemas={schemas}
              relationSchemas={relationSchemas}
              teams={teams as WorkspaceTeam[]}
              lifecycleStates={lifecycleStates}
              onExit={() => onGridModeChange?.(false)}
            />
          ) : (
            <div className={view === 'graph' ? styles.graphView : undefined}>
              <EntityBrowserView
                view={view}
                rows={joinedRows}
                schemaMap={schemaMap}
                schemas={schemas}
                relationSchemas={relationSchemas}
                lifecycleStates={lifecycleStates}
                teams={teams as WorkspaceTeam[]}
                projects={projects}
                workspaceId={workspaceId}
                projectId={projectId}
                projectScope={effectiveProjectScope}
                collectionId={collectionId}
                asOf={asOf}
                includePlannedChanges={effectiveIncludePlannedChanges}
                diffTargetDate={asOf}
                diffIncludePlannedChanges={includePlannedChanges}
                diffIncludeOverdueChanges={includeOverdueChanges}
                q={q}
                typeFilter={typeFilter}
                ownerFilter={ownerFilter}
                statusFilter={statusFilter}
                conditions={conditions}
                entityQuery={entityQuery ?? null}
                executionEntityQuery={executionEntityQuery}
                activeViewConfig={activeViewConfig}
                displayFields={displayFields}
                projectContext={projectContext}
                linkedEntityIds={linkedEntityIds}
                onFocusEntity={focusEntity}
                activeDateField={dateBrowserEnabled ? activeDateField : null}
                sort={sort}
                onSortChange={next => setSort(next)}
                joinAssessmentId={effectiveJoinAssessmentId}
                joinedAssessment={joinedAssessmentContext}
                responsesByEntity={responsesByEntity}
                onCountChange={onCountChange}
                isLoading={isLoading}
                pathWalkSelection={pathWalkSelection}
                onPathWalkChange={setPathWalk}
                mode={
                  readOnly
                    ? {
                        kind: 'snapshot',
                        onConfigChange: setActiveViewConfig,
                        onEntityClick: navigateToEntity
                      }
                    : {
                        kind: 'interactive',
                        tableRowOpensEntityPage,
                        onConfigChange: setActiveViewConfig,
                        onEntityClick: navigateToEntity,
                        onDelete: handleDeleteEntity,
                        onClone: handleCloneEntity,
                        onManageCollections: projectContext
                          ? undefined
                          : entity => setCollectionTarget(entity),
                        onMerge: projectContext ? undefined : handleMergeEntity,
                        selectedIds,
                        onSelectAll: handleSelectAll,
                        onSelectRow: handleSelectRow
                      }
                }
              />
            </div>
          )}
        </>
      )}
      {isPagedBrowse && (
        <Pagination
          pageSize={pageSize}
          onPageSizeChange={size => handlePageSizeChange(String(size))}
          canGoPrev={pageIndex !== 0}
          canGoNext={filteredCount >= pageSize}
          onPrev={goToPreviousPage}
          onNext={goToNextPage}
        />
      )}
      <CloneEntityDialog
        open={!!cloneTarget}
        entityName={cloneTarget ? (cloneTarget._name ?? cloneTarget._slug) : ''}
        onConfirm={confirmCloneEntity}
        onCancel={() => setCloneTarget(null)}
      />
      <DeleteConfirmationDialog
        open={!!hookDeleteTarget}
        title="Delete entity?"
        message={
          hookDeleteTarget ? (
            <>
              The entity <b>{hookDeleteTarget._name ?? hookDeleteTarget._slug}</b> will be
              permanently deleted.
            </>
          ) : (
            ''
          )
        }
        detail="This can't be undone."
        confirmLabel="Delete entity"
        onConfirm={confirmDeleteEntity}
        onCancel={() => setHookDeleteTarget(null)}
      />
      {collectionTarget && (
        <CollectionPickerDialog
          open={true}
          workspaceId={workspaceId}
          entityId={collectionTarget._uid}
          entityName={collectionTarget._name ?? collectionTarget._slug}
          onClose={() => setCollectionTarget(null)}
        />
      )}
      {mergeSource && (
        <MergeWizardDialog
          open={true}
          onClose={() => setMergeSource(null)}
          workspaceId={workspaceId}
          sourceEntityId={mergeSource._uid}
          onNavigateToEntity={navigateToEntity}
        />
      )}
    </>
  );
};
