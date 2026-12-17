import type { EntityQuery, PathStep } from '@arch-register/api-types/entityQueryIR';
import type { EntityRecord } from '@arch-register/api-types/entityContract';
import type { Project } from '@arch-register/api-types/projectCrudContract';
import type { EntitySchema } from '@arch-register/api-types/schemaContract';
import type { RelationSchema } from '@arch-register/api-types/relationSchemaContract';
import type { BrowserView, FilterCondition } from '@arch-register/api-types/viewContract';
import type { WorkspaceLifecycleState } from '@arch-register/api-types/workspaceContract';
import type { WorkspaceTeam } from '@arch-register/api-types/workspaceConfigContract';
import { useMemo, type ReactNode } from 'react';
import { BubbleChartView } from './BubbleChartView';
import { CardsView } from './CardsView';
import { EntityBrowserGraphView } from './EntityBrowserGraphView';
import { ConformanceView } from './ConformanceView';
import { CompareDatesView } from './CompareDatesView';
import { RelationColumnsView } from './RelationColumnsView';
import { HeatmapView } from './HeatmapView';
import { NestedMapView } from './NestedMapView';
import type { MapOverlay } from './mapOverlays';
import { RelationMatrixView } from './RelationMatrixView';
import { RadarView } from './RadarView';
import { TableView, type TableViewProps } from './TableView';
import { TimelineView } from './TimelineView';
import { TreeView } from './TreeView';
import { TraceabilityView } from './TraceabilityView';
import { TrailView } from './TrailView';
import type { BrowserEntityRecord, ProjectBrowserContext } from './entityBrowserState';
import type { EntityDisplayField } from './entityDisplayFields';
import type { JoinedAssessmentContext } from './entityFieldSources';

const noopEntityAction = (_entity: EntityRecord) => {};
const noopConfigChange = (_config: unknown) => {};
const noopEntityClick = (_entityId: string) => {};

type EntityBrowserViewData = {
  view: BrowserView;
  rows: BrowserEntityRecord[];
  schemaMap: Map<string, { schema: EntitySchema; index: number }>;
  schemas: EntitySchema[];
  relationSchemas: RelationSchema[];
  lifecycleStates: WorkspaceLifecycleState[];
  teams?: WorkspaceTeam[];
  projects: Project[];
  workspaceId: string;
  projectId?: string;
  projectScope: 'project' | 'all';
  collectionId?: string | null;
  q: string;
  asOf?: string;
  includePlannedChanges?: boolean;
  typeFilter: string | null;
  ownerFilter: string | null;
  statusFilter: string | null;
  conditions?: FilterCondition[];
  entityQuery?: EntityQuery | null;
  executionEntityQuery?: EntityQuery | null;
  activeViewConfig: unknown;
  displayFields: EntityDisplayField[];
  projectContext?: ProjectBrowserContext;
  linkedEntityIds?: string[];
  onFocusEntity?: (entityId: string) => void;
  activeDateField?: TableViewProps['activeDateField'];
  /** Current `sort` string; with `onSortChange`, makes table column headers clickable. */
  sort?: string;
  onSortChange?: (sort: string) => void;
  unsupportedView?: ReactNode;
  joinAssessmentId?: string | null;
  joinedAssessment?: JoinedAssessmentContext | null;
  responsesByEntity?: Map<string, Record<string, string | number | boolean>>;
  onCountChange?: (count: number) => void;
  /** Map view only: selectable heat overlays (see `NestedMapView`'s `overlays`). */
  mapOverlays?: MapOverlay[];
  /** Map view only: dims boxes not owned by one of these owners. */
  mapDimOwnerIds?: string[];
  diffTargetDate?: string;
  diffIncludePlannedChanges?: boolean;
  diffIncludeOverdueChanges?: boolean;
  isLoading?: boolean;
  /** Path-walker view: the currently walked chain (one selected entity id per column) and a
   *  callback that persists a new hop sequence + selection together. When omitted (e.g. published
   *  embeds) the view keeps both in local state instead, seeded from `activeViewConfig`. */
  pathWalkSelection?: string[];
  onPathWalkChange?: (hops: PathStep[], selection: string[]) => void;
};

type EntityBrowserViewMode =
  | {
      kind: 'interactive';
      tableRowOpensEntityPage?: boolean;
      onConfigChange: (config: unknown) => void;
      onEntityClick: (entityId: string) => void;
      onDelete: (entity: EntityRecord) => void;
      onClone: (entity: EntityRecord) => void;
      onManageCollections?: (entity: EntityRecord) => void;
      onMerge?: (entity: EntityRecord) => void;
      selectedIds?: Set<string>;
      onSelectAll?: () => void;
      onSelectRow?: (uid: string) => void;
    }
  | {
      kind: 'configure';
      onConfigChange: (config: unknown) => void;
    }
  | {
      kind: 'published';
      onEntityClick: (entityId: string) => void;
    }
  | {
      kind: 'snapshot';
      onConfigChange: (config: unknown) => void;
      onEntityClick: (entityId: string) => void;
    };

export type EntityBrowserViewProps = EntityBrowserViewData & {
  mode: EntityBrowserViewMode;
};

export const EntityBrowserView = ({
  view,
  rows,
  schemaMap,
  schemas,
  relationSchemas,
  lifecycleStates,
  teams,
  projects,
  workspaceId,
  projectId,
  projectScope,
  collectionId,
  q,
  asOf,
  includePlannedChanges,
  typeFilter,
  ownerFilter,
  statusFilter,
  conditions,
  entityQuery,
  executionEntityQuery,
  activeViewConfig,
  displayFields,
  projectContext,
  linkedEntityIds,
  onFocusEntity,
  activeDateField,
  sort,
  onSortChange,
  unsupportedView = null,
  joinAssessmentId,
  joinedAssessment,
  responsesByEntity,
  onCountChange,
  mapOverlays,
  mapDimOwnerIds,
  diffTargetDate,
  diffIncludePlannedChanges,
  diffIncludeOverdueChanges,
  isLoading = false,
  pathWalkSelection,
  onPathWalkChange,
  mode
}: EntityBrowserViewProps) => {
  const readOnly = mode.kind !== 'interactive';
  const hideToolbar = mode.kind === 'published';
  const onConfigChange = mode.kind === 'published' ? noopConfigChange : mode.onConfigChange;
  const onEntityClick = mode.kind === 'configure' ? noopEntityClick : mode.onEntityClick;
  const focusEntity = mode.kind === 'interactive' ? onFocusEntity : undefined;
  const onDelete = mode.kind === 'interactive' ? mode.onDelete : noopEntityAction;
  const onClone = mode.kind === 'interactive' ? mode.onClone : noopEntityAction;
  const onManageCollections = mode.kind === 'interactive' ? mode.onManageCollections : undefined;
  const onMerge = mode.kind === 'interactive' ? mode.onMerge : undefined;
  const selectedIds = mode.kind === 'interactive' ? mode.selectedIds : undefined;
  const onSelectAll = mode.kind === 'interactive' ? mode.onSelectAll : undefined;
  const onSelectRow = mode.kind === 'interactive' ? mode.onSelectRow : undefined;
  const rootSchemaIds = useMemo(
    () => (typeFilter != null ? [typeFilter] : [...new Set(rows.map(row => row._schema.id))]),
    [typeFilter, rows]
  );
  switch (view) {
    case 'graph':
      return (
        <EntityBrowserGraphView
          workspaceId={workspaceId}
          rows={rows}
          schemas={schemas}
          activeViewConfig={activeViewConfig}
          onConfigChange={onConfigChange}
          onEntityClick={onEntityClick}
          isLoading={isLoading}
          hideToolbar={hideToolbar}
          allowActions={mode.kind === 'interactive'}
          projectId={projectId}
          asOf={asOf}
          includePlannedChanges={includePlannedChanges}
        />
      );
    case 'compare-dates':
      return (
        <CompareDatesView
          workspaceId={workspaceId}
          projectId={projectId}
          projectScope={projectScope}
          collectionId={collectionId}
          q={q}
          conditions={conditions ?? []}
          entityQuery={entityQuery}
          targetDate={diffTargetDate}
          includePlannedChanges={diffIncludePlannedChanges ?? true}
          includeOverdueChanges={diffIncludeOverdueChanges ?? false}
          schemas={schemas}
          lifecycleStates={lifecycleStates}
          teams={teams ?? []}
          missingDateSubtitle={
            mode.kind === 'configure' || mode.kind === 'published'
              ? 'Set a date to compare against in the widget settings.'
              : undefined
          }
        />
      );
    case 'nested-map':
      return (
        <NestedMapView
          workspaceId={workspaceId}
          projectId={projectId}
          projectScope={projectScope}
          q={q}
          asOf={asOf}
          includePlannedChanges={includePlannedChanges}
          typeFilter={typeFilter}
          ownerFilter={ownerFilter}
          statusFilter={statusFilter}
          conditions={conditions}
          rootSchemaIds={rootSchemaIds}
          entityQuery={executionEntityQuery}
          onEntityClick={onEntityClick}
          config={activeViewConfig}
          onConfigChange={onConfigChange}
          linkedEntityIds={linkedEntityIds}
          hideToolbar={hideToolbar}
          displayFields={displayFields}
          lifecycleStates={lifecycleStates}
          joinAssessmentId={joinAssessmentId}
          joinedAssessment={joinedAssessment}
          onCountChange={onCountChange}
          overlays={mapOverlays}
          dimOwnerIds={mapDimOwnerIds}
        />
      );
    case 'relation-columns':
      return (
        <RelationColumnsView
          rows={rows}
          onEntityClick={onEntityClick}
          config={activeViewConfig}
          onConfigChange={onConfigChange}
          linkedEntityIds={linkedEntityIds}
          onFocusEntity={focusEntity}
          hideToolbar={hideToolbar}
          displayFields={displayFields}
        />
      );
    case 'relation-matrix':
      return (
        <RelationMatrixView
          rows={rows}
          schemaMap={schemaMap}
          onEntityClick={onEntityClick}
          config={activeViewConfig}
          onConfigChange={onConfigChange}
          linkedEntityIds={linkedEntityIds}
          hideToolbar={hideToolbar}
          joinedAssessment={joinedAssessment}
        />
      );
    case 'traceability':
      return (
        <TraceabilityView
          rows={rows}
          rootSchemaIds={rootSchemaIds}
          schemas={schemas}
          relationSchemas={relationSchemas}
          projects={projects}
          workspaceId={workspaceId}
          projectId={projectId}
          executionEntityQuery={executionEntityQuery}
          config={activeViewConfig}
          onConfigChange={onConfigChange}
          onEntityClick={onEntityClick}
          hideToolbar={hideToolbar}
          isLoading={isLoading}
        />
      );
    case 'trail':
      return (
        <TrailView
          rows={rows}
          schemas={schemas}
          relationSchemas={relationSchemas}
          workspaceId={workspaceId}
          config={activeViewConfig}
          onEntityClick={onEntityClick}
          isLoading={isLoading}
          selection={pathWalkSelection}
          onWalkChange={onPathWalkChange}
        />
      );
    case 'timeline':
      return (
        <TimelineView
          rows={rows}
          schemas={schemas}
          lifecycleStates={lifecycleStates}
          onEntityClick={onEntityClick}
          config={activeViewConfig}
          onConfigChange={onConfigChange}
          workspaceId={workspaceId}
          projects={projects}
          projectId={projectId}
          projectScope={projectScope}
          q={q}
          asOf={asOf}
          includePlannedChanges={includePlannedChanges}
          entityQuery={executionEntityQuery}
          typeFilter={typeFilter}
          ownerFilter={ownerFilter}
          statusFilter={statusFilter}
          conditions={conditions}
          linkedEntityIds={linkedEntityIds}
          hideToolbar={hideToolbar}
        />
      );
    case 'radar':
      return (
        <RadarView
          rows={rows}
          linkedEntityIds={linkedEntityIds}
          onEntityClick={onEntityClick}
          config={activeViewConfig}
          onConfigChange={onConfigChange}
          hideToolbar={hideToolbar}
          joinedAssessment={joinedAssessment}
        />
      );
    case 'bubble-chart':
      return (
        <BubbleChartView
          rows={rows}
          linkedEntityIds={linkedEntityIds}
          onEntityClick={onEntityClick}
          config={activeViewConfig}
          onConfigChange={onConfigChange}
          hideToolbar={hideToolbar}
          joinedAssessment={joinedAssessment}
        />
      );
    case 'heatmap':
      return (
        <HeatmapView
          rows={rows}
          linkedEntityIds={linkedEntityIds}
          onEntityClick={onEntityClick}
          config={activeViewConfig}
          onConfigChange={onConfigChange}
          hideToolbar={hideToolbar}
          joinedAssessment={joinedAssessment}
        />
      );
    case 'tree':
      return (
        <TreeView
          workspaceId={workspaceId}
          projectId={projectId}
          projectScope={projectScope}
          q={q}
          asOf={asOf}
          includePlannedChanges={includePlannedChanges}
          entityQuery={executionEntityQuery}
          typeFilter={typeFilter}
          ownerFilter={ownerFilter}
          statusFilter={statusFilter}
          conditions={conditions}
          schemaMap={schemaMap}
          onEntityClick={onEntityClick}
          onDelete={onDelete}
          onClone={onClone}
          onManageCollections={onManageCollections}
          onMerge={onMerge}
          lifecycleStates={lifecycleStates}
          projectContext={projectContext}
          readOnly={readOnly}
          config={activeViewConfig}
          displayFields={displayFields}
          joinAssessmentId={joinAssessmentId}
          responsesByEntity={responsesByEntity}
          onCountChange={onCountChange}
        />
      );
    case 'conformance':
      return (
        <ConformanceView rows={rows} onEntityClick={onEntityClick} hideToolbar={hideToolbar} />
      );
    case 'cards':
      return (
        <CardsView
          rows={rows}
          schemaMap={schemaMap}
          onEntityClick={onEntityClick}
          onDelete={onDelete}
          onClone={onClone}
          onManageCollections={onManageCollections}
          onMerge={onMerge}
          lifecycleStates={lifecycleStates}
          projectContext={projectContext}
          readOnly={readOnly}
          config={activeViewConfig}
          displayFields={displayFields}
        />
      );
    case 'table':
      return (
        <TableView
          rows={rows}
          schemaMap={schemaMap}
          activeDateField={activeDateField}
          sort={sort}
          onSortChange={onSortChange}
          onEntityClick={onEntityClick}
          onDelete={onDelete}
          onClone={onClone}
          onManageCollections={onManageCollections}
          onMerge={onMerge}
          selectedIds={selectedIds}
          onSelectAll={onSelectAll}
          onSelectRow={onSelectRow}
          lifecycleStates={lifecycleStates}
          projectContext={projectContext}
          readOnly={readOnly}
          config={activeViewConfig}
          displayFields={displayFields}
          hideTypeColumn={typeFilter != null}
          rowOpensEntityPage={mode.kind === 'interactive' && mode.tableRowOpensEntityPage}
        />
      );
    default:
      return unsupportedView;
  }
};
