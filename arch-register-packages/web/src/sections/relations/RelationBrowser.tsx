import { useCallback, useMemo, useState } from 'react';
import { relationLabel } from '../../lib/relationLabel';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  TbCheck,
  TbCopy,
  TbPencil,
  TbTrash,
  TbDownload,
  TbUpload,
  TbAffiliate,
  TbTable
} from 'react-icons/tb';
import { DeleteConfirmationDialog } from '@diagram-craft/app-components/DeleteConfirmationDialog';
import styles from './RelationBrowser.module.css';
import { ViewControls, ViewControlsSpacer } from '../../components/ViewControls';
import { Chip } from '../../components/Chip';
import { Pagination } from '../../components/Pagination';
import { Title } from '../../components/Title';
import { LabeledSelect } from '../../components/LabeledSelect';
import { Table } from '../../components/table/Table';
import { DataTable, type DataTableColumn } from '../../components/table/DataTable';
import { TypeBadge } from '../../components/TypeBadge';
import { useTableSort } from '../../components/table/useTableSort';
import { DropdownMenu, type MenuItem } from '../../components/DropdownMenu';
import { TitleMenu } from '../../components/TitleMenu';
import { useEntityDrawer } from '../entities/entityDrawer/useEntityDrawer';
import { useWorkspaceContext } from '../../layouts/WorkspaceContext';
import { useTeams, useLifecycleStates } from '../../hooks/useWorkspaceConfig';
import type { WorkspaceTeam } from '@arch-register/api-types/workspaceConfigContract';
import { useSavedViews, useCreateSavedView, useUpdateSavedView } from '../../hooks/useSavedViews';
import { useDeleteRelation } from '../../hooks/useRelations';
import { useEntitiesByIds } from '../../hooks/useEntities';
import { relationIds } from '../../lib/entityEditState';
import { resolveSchemaColor } from '../../lib/schemaPresentation';
import { RelationDrawer } from './RelationDrawer';
import { RelationBlastRadiusDialog } from './RelationBlastRadiusDialog';
import { SaveViewDialog } from '../entities/components/EntityBrowser';
import { RelationEditDialog } from '../../dialogs/RelationEditDialog';
import { useRelationBrowserData } from './useRelationBrowserData';
import { RelationQueryModeControls } from './RelationQueryModeControls';
import {
  buildRelationSavedViewPayload,
  formatFieldValue,
  parseRelationTableFieldIdsFromSearch,
  type RelationBrowserView,
  RELATION_GRAPH_TYPE_LABEL
} from './relationBrowserState';
import { PROJECTION_FIELD_PREFIX } from '../entities/components/entityDisplayFields';
import { exportRelationsToCSV } from '../../lib/relationCsv';
import { downloadBlob } from '../../lib/browserDownload';
import { RelationGraphView } from './RelationGraphView';
import { RelationGrid } from './RelationGrid';

// Standalone relation-rooted browser (#2689/#2784): lists relation instances via the /relations/query
// endpoint, distinct from the entity-embedded relation tab (EntityRelationsTab/RelationRecordList),
// which stays untouched. Graph view is deliberately flat: it uses only the matching relation
// instances and their endpoint entities, with no further traversal.
//
// No separate schema picker (#2698): "type" is just another filter condition (see
// relationBrowserState.ts), so the browser shows relations across every
// schema at once by default, and every relation schema's fields are filterable regardless of Type.
// A "Type" column is always shown; per-schema field *columns* only make sense once the filters
// narrow to exactly one schema (`activeSchema`), since which fields exist depends on which schema a
// given row belongs to — that's the one place activeSchema is still needed.
//
// Row detail, entity links, and saved views (#2699): clicking a row opens the
// RelationDrawer (which links on to the In/Out entities); the graph view still uses the
// RelationDetailPopover for edges.
// Saved views reuse the entity browser's SaveViewDialog and useSavedViews hooks as-is — relation-rooted
// saved views persist the canonical query plus the selected table/graph mode.
type Relation = ReturnType<typeof useRelationBrowserData>['relations'][number];

export const RelationBrowser = ({ workspaceId }: { workspaceId: string }) => {
  const search = useSearch({ strict: false });
  const view: RelationBrowserView = search.viewMode === 'graph' ? 'graph' : 'table';
  const edgeLabelFieldId = search.edgeLabelFieldId ?? RELATION_GRAPH_TYPE_LABEL;
  const edgeColorFieldId = search.edgeColorFieldId ?? RELATION_GRAPH_TYPE_LABEL;
  const relationGraphMode = search.relationGraphMode ?? undefined;
  const configuredTableFieldIds = useMemo(
    () => parseRelationTableFieldIdsFromSearch({ tableFieldIds: search.tableFieldIds }),
    [search.tableFieldIds]
  );
  const {
    relationSchemas,
    entitySchemas,
    enums,
    relationQuery,
    setRelationQuery,
    activeSchema,
    relations,
    total,
    isLoading,
    goToNextPage,
    goToPreviousPage,
    handlePageSizeChange,
    pageIndex,
    pageSize
  } = useRelationBrowserData(workspaceId, view);
  const { data: owners = [] } = useTeams(workspaceId);
  const { data: lifecycleStates = [] } = useLifecycleStates(workspaceId);
  const entitySchemaById = useMemo(
    () => new Map(entitySchemas.map((schema, index) => [schema.id, { schema, index }])),
    [entitySchemas]
  );
  const navigate = useNavigate();
  const { openEntityDrawer } = useEntityDrawer();
  const { permissions } = useWorkspaceContext();

  // Spreadsheet-style editing needs a single relation schema so the columns are its fields
  const [gridMode, setGridMode] = useState(false);
  const canEditGrid = view === 'table' && activeSchema != null;
  const gridActive = gridMode && canEditGrid;
  const [selectedRelationId, setSelectedRelationId] = useState<string | null>(null);
  const [blastRadiusRelationId, setBlastRadiusRelationId] = useState<string | null>(null);
  const [isSavingView, setIsSavingView] = useState(false);
  const [editRelationId, setEditRelationId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    relationId: string;
    inEntityId: string;
    outEntityId: string;
    label: string;
  } | null>(null);
  const deleteMutation = useDeleteRelation(workspaceId);

  const { data: savedViews = [] } = useSavedViews(workspaceId, {
    enabled: search.viewId != null || isSavingView
  });
  const createSavedViewMutation = useCreateSavedView(workspaceId);
  const updateSavedViewMutation = useUpdateSavedView(workspaceId);
  const activeSavedView = useMemo(
    () => savedViews.find(view => view.id === search.viewId) ?? null,
    [savedViews, search.viewId]
  );

  const setView = useCallback(
    (next: RelationBrowserView) => {
      navigate({
        to: '/$workspaceSlug/entities/relations',
        params: { workspaceSlug: workspaceId },
        search: (previous: Record<string, unknown>) => ({
          ...previous,
          viewMode: next === 'table' ? undefined : next,
          viewId: undefined
        })
      });
    },
    [navigate, workspaceId]
  );

  const setEdgeLabelFieldId = useCallback(
    (next: string) => {
      navigate({
        to: '/$workspaceSlug/entities/relations',
        params: { workspaceSlug: workspaceId },
        search: (previous: Record<string, unknown>) => ({
          ...previous,
          edgeLabelFieldId: next === RELATION_GRAPH_TYPE_LABEL ? undefined : next
        })
      });
    },
    [navigate, workspaceId]
  );

  const setEdgeColorFieldId = useCallback(
    (next: string) => {
      navigate({
        to: '/$workspaceSlug/entities/relations',
        params: { workspaceSlug: workspaceId },
        search: (previous: Record<string, unknown>) => ({
          ...previous,
          edgeColorFieldId: next === RELATION_GRAPH_TYPE_LABEL ? undefined : next
        })
      });
    },
    [navigate, workspaceId]
  );

  const handleExport = useCallback(async () => {
    try {
      // The full stored query, not `conditions` - a relationForward/relationBackward traversal or
      // a projection column (#3120) round-trips through `conditions` lossily, so exporting from it
      // would silently apply a different, incomplete filter.
      const blob = await exportRelationsToCSV(workspaceId, relationQuery);
      downloadBlob(blob, `relations-${new Date().toISOString().split('T')[0]}.csv`);
    } catch (error) {
      console.error('Relation export failed:', error);
      alert('Failed to export relations. Please try again.');
    }
  }, [relationQuery, workspaceId]);

  const handleImport = useCallback(() => {
    navigate({
      to: '/$workspaceSlug/entities/relations/import',
      params: { workspaceSlug: workspaceId }
    });
  }, [navigate, workspaceId]);

  // A saved view's config.table.fieldIds (curated columns, possibly including `_projection:`
  // aliases from the query's own `projections`) takes precedence when set; otherwise every field
  // on the active relation schema shows, as before.
  const fieldIds = configuredTableFieldIds ?? activeSchema?.fields.map(field => field.id) ?? [];
  const fieldLabelById = (fieldId: string): string =>
    fieldId.startsWith(PROJECTION_FIELD_PREFIX)
      ? fieldId.slice(PROJECTION_FIELD_PREFIX.length)
      : (activeSchema?.fields.find(field => field.id === fieldId)?.name ?? fieldId);
  const getFieldValue = (relation: (typeof relations)[number], fieldId: string): unknown =>
    fieldId.startsWith(PROJECTION_FIELD_PREFIX)
      ? (relation._projections as Record<string, unknown> | undefined)?.[
          fieldId.slice(PROJECTION_FIELD_PREFIX.length)
        ]
      : relation[fieldId];
  const fieldTypeById = useMemo(
    () => new Map((activeSchema?.fields ?? []).map(field => [field.id, field.type])),
    [activeSchema]
  );
  // entityRelation-valued columns (e.g. a Data Flow's carried Data Entities) store raw entity ids
  // — resolve them to names up front so the table can render a plain "A, B, C" list rather than a
  // JSON array of uuids.
  const entityRelationFieldIds = useMemo(
    () =>
      (activeSchema?.fields ?? [])
        .filter(field => field.type === 'entityRelation')
        .map(field => field.id),
    [activeSchema]
  );
  const referenceIds = useMemo(
    () =>
      entityRelationFieldIds.length
        ? (relations ?? []).flatMap(relation =>
            entityRelationFieldIds.flatMap(fieldId => relationIds(relation[fieldId]))
          )
        : [],
    [relations, entityRelationFieldIds]
  );
  const referenceLookup = useEntitiesByIds(workspaceId, referenceIds);

  const comparators: Record<
    string,
    (a: (typeof relations)[number], b: (typeof relations)[number]) => number
  > = {
    _in: (a, b) => a._in.name.localeCompare(b._in.name),
    _out: (a, b) => a._out.name.localeCompare(b._out.name),
    _schema: (a, b) => a._schema.name.localeCompare(b._schema.name),
    _owner: (a, b) => compareFieldValues(a._owner?.name ?? null, b._owner?.name ?? null),
    _lifecycle: (a, b) => compareFieldValues(a._lifecycle?.name ?? null, b._lifecycle?.name ?? null)
  };
  for (const fieldId of fieldIds) {
    comparators[fieldId] = (a, b) =>
      compareFieldValues(getFieldValue(a, fieldId), getFieldValue(b, fieldId));
  }
  const { sorted, sort, toggleSort, setSort } = useTableSort(relations, comparators);
  const sortValue = sort?.key ?? 'none';
  const handleSortChange = (value: string) =>
    setSort(value === 'none' ? null : { key: value, dir: 'asc' });
  const renderEndpoint = (endpoint: Relation['_in']) => {
    const entry = entitySchemaById.get(endpoint.schemaId ?? '');
    return (
      <span className={styles.endpoint}>
        {entry && (
          <TypeBadge
            color={resolveSchemaColor(entry.schema, entry.index)}
            name={entry.schema.name}
            icon={entry.schema.icon}
            size={18}
          />
        )}
        {endpoint.name}
      </span>
    );
  };

  const columns: DataTableColumn<Relation>[] = [
    {
      id: '_in',
      header: 'In',
      size: 220,
      minSize: 120,
      meta: { sortable: true, label: 'In' },
      cell: ({ row }) => renderEndpoint(row.original._in)
    },
    {
      id: '_out',
      header: 'Out',
      size: 220,
      minSize: 120,
      meta: { sortable: true, label: 'Out' },
      cell: ({ row }) => renderEndpoint(row.original._out)
    },
    {
      id: '_schema',
      header: 'Type',
      meta: { sortable: true, label: 'Type' },
      cell: ({ row }) => <Chip tone="ghost">{row.original._schema.name}</Chip>
    },
    {
      id: '_owner',
      header: 'Owner',
      meta: { sortable: true, label: 'Owner' },
      cell: ({ row }) => <span className="dim">{row.original._owner?.name ?? ''}</span>
    },
    {
      id: '_lifecycle',
      header: 'Lifecycle',
      meta: { sortable: true, label: 'Lifecycle' },
      cell: ({ row }) => <span className="dim">{row.original._lifecycle?.name ?? ''}</span>
    },
    ...fieldIds.map(
      (fieldId): DataTableColumn<Relation> => ({
        id: fieldId,
        header: fieldLabelById(fieldId),
        meta: { sortable: true, label: fieldLabelById(fieldId) },
        cell: ({ row }) =>
          formatFieldValue(
            getFieldValue(row.original, fieldId),
            fieldTypeById.get(fieldId),
            referenceLookup
          )
      })
    ),
    {
      id: '_actions',
      header: '',
      size: 40,
      meta: { interactive: true, align: 'right', width: 28, selectable: false },
      cell: ({ row }) => {
        const relation = row.original;
        return (
          <DropdownMenu
            trigger={<Table.DotsButton />}
            items={[
              {
                label: 'View blast radius',
                icon: <TbAffiliate size={14} />,
                onClick: () => setBlastRadiusRelationId(relation._uid)
              },
              ...(relation.canEdit
                ? [
                    {
                      label: 'Edit',
                      icon: <TbPencil size={14} />,
                      onClick: () => setEditRelationId(relation._uid)
                    }
                  ]
                : []),
              ...(relation.canDelete
                ? [
                    {
                      label: 'Delete',
                      icon: <TbTrash size={14} />,
                      danger: true,
                      onClick: () =>
                        setDeleteTarget({
                          relationId: relation._uid,
                          inEntityId: relation._in.id,
                          outEntityId: relation._out.id,
                          label: relationLabel(relation)
                        })
                    }
                  ]
                : [])
            ]}
          />
        );
      }
    }
  ];
  const selectedRelation = relations.find(relation => relation._uid === selectedRelationId);

  const handleSaveView = async (
    name: string,
    description: string,
    _scope: unknown,
    isAdminView: boolean
  ) => {
    try {
      await createSavedViewMutation.mutateAsync(
        buildRelationSavedViewPayload({
          name,
          description,
          isAdminView,
          viewMode: view,
          relationQuery,
          edgeLabelFieldId,
          edgeColorFieldId
        })
      );
    } catch {
      // Error handling is done by TanStack Query
    }
  };

  const handleUpdateSavedView = async () => {
    if (!permissions.canManageViews || activeSavedView == null) return;
    const payload = buildRelationSavedViewPayload({
      name: activeSavedView.name,
      description: activeSavedView.description ?? '',
      isAdminView: activeSavedView.isAdminView,
      viewMode: view,
      relationQuery,
      edgeLabelFieldId,
      edgeColorFieldId
    });
    try {
      await updateSavedViewMutation.mutateAsync({
        id: activeSavedView.id,
        body: { viewMode: view, filters: payload.filters, config: payload.config }
      });
    } catch {
      // Error handling is done by TanStack Query
    }
  };

  const menuItems: MenuItem[] = [];
  if (permissions.canManageViews) {
    if (activeSavedView != null) {
      menuItems.push({
        label: `Save View (${activeSavedView.name})`,
        icon: <TbCheck size={14} />,
        onClick: handleUpdateSavedView
      });
    }
    menuItems.push({
      label: 'Save View As...',
      icon: <TbCopy size={14} />,
      onClick: () => setIsSavingView(true)
    });
  }

  menuItems.push({
    label: gridMode ? 'Stop editing as grid' : 'Edit as grid',
    icon: <TbTable size={14} />,
    // Needs the Table view filtered to a single relation schema; a grid that is already on can be left
    disabled: !canEditGrid && !gridMode,
    onClick: () => setGridMode(!gridMode)
  });

  menuItems.push({
    label: 'Export CSV',
    icon: <TbDownload size={14} />,
    onClick: handleExport
  });
  if (permissions.canCreateEntities) {
    menuItems.push({
      label: 'Import CSV',
      icon: <TbUpload size={14} />,
      onClick: handleImport
    });
  }

  return (
    <div className={`${styles.screen} ${view === 'graph' ? styles.graphMode : ''}`}>
      <div className={styles.header}>
        <Title
          breadcrumb={[
            {
              label: 'Home',
              onClick: () =>
                navigate({ to: '/$workspaceSlug', params: { workspaceSlug: workspaceId } })
            }
          ]}
          title={activeSavedView?.name ?? 'All Relations'}
          chips={
            !isLoading && (
              <span data-testid="relation-browser-count" className={styles.count}>
                {total}
              </span>
            )
          }
          description={
            activeSavedView?.description ||
            'Browse and filter typed relation instances across the workspace.'
          }
          menu={
            menuItems.length > 0 && <TitleMenu label="Relation browser actions" items={menuItems} />
          }
        />
      </div>

      <ViewControls variant="page">
        <RelationQueryModeControls
          workspaceId={workspaceId}
          relationQuery={relationQuery}
          setRelationQuery={setRelationQuery}
          relationSchemas={relationSchemas}
          entitySchemas={entitySchemas}
          enums={enums}
          owners={owners}
          lifecycleStates={lifecycleStates}
        />
        <ViewControlsSpacer />
        <div style={{ display: 'flex', gap: 8 }}>
          {view === 'table' && (
            <LabeledSelect
              label="Sort"
              value={sortValue}
              onChange={handleSortChange}
              options={[
                { value: 'none', label: 'Default' },
                { value: '_in', label: 'In' },
                { value: '_out', label: 'Out' },
                { value: '_schema', label: 'Type' }
              ]}
            />
          )}
          <LabeledSelect
            label="View"
            value={view}
            onChange={value => setView((value as RelationBrowserView) ?? 'table')}
            options={[
              { value: 'table', label: 'Table' },
              { value: 'graph', label: 'Graph' }
            ]}
          />
        </div>
      </ViewControls>

      {gridActive && activeSchema ? (
        <RelationGrid
          workspaceId={workspaceId}
          schema={activeSchema}
          rows={relations}
          teams={owners as WorkspaceTeam[]}
          lifecycleStates={lifecycleStates}
          onExit={() => setGridMode(false)}
        />
      ) : view === 'table' ? (
        <DataTable
          // Remount when the column set changes (another saved view / schema) so local
          // widths don't leak between unrelated column sets.
          key={fieldIds.join('|')}
          scroll
          resizable
          columns={columns}
          data={sorted}
          getRowId={relation => relation._uid}
          sort={sort}
          onSort={toggleSort}
          onRowClick={relation => setSelectedRelationId(relation._uid)}
          emptyState={isLoading ? 'Loading…' : 'No relation instances found.'}
        />
      ) : (
        <div className={styles.graphContainer}>
          <RelationGraphView
            workspaceId={workspaceId}
            relations={relations}
            relationSchemas={relationSchemas}
            entitySchemas={entitySchemas}
            isLoading={isLoading}
            edgeLabelFieldId={edgeLabelFieldId}
            onEdgeLabelFieldIdChange={setEdgeLabelFieldId}
            edgeColorFieldId={edgeColorFieldId}
            onEdgeColorFieldIdChange={setEdgeColorFieldId}
            typedRelationMode={relationGraphMode}
            onEntityClick={entityId => openEntityDrawer(entityId)}
          />
        </div>
      )}

      {view === 'table' && (
        <Pagination
          pageSize={pageSize}
          onPageSizeChange={size => handlePageSizeChange(String(size))}
          canGoPrev={pageIndex !== 0}
          canGoNext={pageIndex * pageSize + relations.length < total}
          onPrev={goToPreviousPage}
          onNext={goToNextPage}
        />
      )}

      {selectedRelation && (
        <RelationDrawer
          workspaceSlug={workspaceId}
          relation={selectedRelation}
          relationSchema={relationSchemas.find(schema => schema.id === selectedRelation._schema.id)}
          onClose={() => setSelectedRelationId(null)}
        />
      )}

      <SaveViewDialog
        open={isSavingView}
        onClose={() => setIsSavingView(false)}
        onSave={handleSaveView}
        showAdminOption={permissions.canManageAdminViews}
      />

      <RelationEditDialog
        open={editRelationId != null}
        onClose={() => setEditRelationId(null)}
        workspaceId={workspaceId}
        relationId={editRelationId}
      />

      <RelationBlastRadiusDialog
        open={blastRadiusRelationId != null}
        onClose={() => setBlastRadiusRelationId(null)}
        workspaceId={workspaceId}
        relationId={blastRadiusRelationId}
        schemas={entitySchemas}
        lifecycleStates={lifecycleStates}
      />

      <DeleteConfirmationDialog
        open={deleteTarget != null}
        title="Delete relation?"
        message={
          <>
            The relation <b>{deleteTarget?.label}</b> will be permanently deleted.
          </>
        }
        detail="This can't be undone."
        confirmLabel="Delete relation"
        onConfirm={() => {
          if (deleteTarget) {
            deleteMutation.mutate({
              relationId: deleteTarget.relationId,
              inEntityId: deleteTarget.inEntityId,
              outEntityId: deleteTarget.outEntityId
            });
            setDeleteTarget(null);
          }
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
};

const compareFieldValues = (a: unknown, b: unknown): number => {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b));
};
