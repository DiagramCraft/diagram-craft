import { useCallback, useMemo, useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { TbX } from 'react-icons/tb';
import { Button } from '@diagram-craft/app-components/Button';
import type { EntityBatchPatch, EntityRecord } from '@arch-register/api-types/entityContract';
import type { EntitySchema } from '@arch-register/api-types/schemaContract';
import type { RelationSchema } from '@arch-register/api-types/relationSchemaContract';
import type { WorkspaceTeam } from '@arch-register/api-types/workspaceConfigContract';
import type { WorkspaceLifecycleState } from '@arch-register/api-types/workspaceContract';
import { useWorkspaceAuthorization } from '../../../auth/WorkspaceAuthorizationContext';
import { DataTable, type DataTableColumn } from '../../../components/table/DataTable';
import { useStagedGridEdits, type RowResult } from '../../../components/table/useStagedGridEdits';
import { useBatchUpdateEntities } from '../../../hooks/useEntities';
import {
  useSubmitBulkEntityChangeApproval,
  useSubmitEntityChangeApproval
} from '../../../hooks/useEntityChanges';
import { useEnums } from '../../../hooks/useEnums';
import { useWorkspaceMembers } from '../../../hooks/useWorkspaceMembers';
import { entitiesBySchemaQuery, invalidateEntityQueries } from '../../../queries/entities';
import { relationsQuery } from '../../../queries/relations';
import { orpcClient } from '../../../lib/orpcClient';
import { fieldGroupAccessInSchema } from './bulkEditFields';
import {
  buildEntityGridColumns,
  buildRowChanges,
  type EntityGridContext,
  type OwnedRelation
} from './entityGridColumns';
import { buildBaseMutationBody, entityRequiresApproval } from './useEntityBrowserSelection';
import styles from './EntityGrid.module.css';

type GridRow = EntityRecord & { _staged?: Record<string, unknown> };

type Props = {
  workspaceId: string;
  schema: EntitySchema;
  rows: EntityRecord[];
  schemaMap: Map<string, { schema: EntitySchema; index: number }>;
  schemas: EntitySchema[];
  relationSchemas: RelationSchema[];
  teams: WorkspaceTeam[];
  lifecycleStates: WorkspaceLifecycleState[];
  onExit: () => void;
};

type SaveSummary = {
  applied: number;
  proposed: number;
  problems: number;
};

// Above this many rows only the visible ones are rendered
const ROW_HEIGHT = 37;

export const EntityGrid = ({
  workspaceId,
  schema,
  rows,
  schemaMap,
  schemas,
  relationSchemas,
  teams,
  lifecycleStates,
  onExit
}: Props) => {
  const queryClient = useQueryClient();
  const { getFieldGroupAccess } = useWorkspaceAuthorization(workspaceId);
  const { data: enums = [] } = useEnums(workspaceId);
  const { data: members = [] } = useWorkspaceMembers(workspaceId);
  const principalOptions = useMemo(
    () => [
      ...members.map(m => ({ value: `user:${m.user_id}`, label: m.display_name })),
      ...teams.map(t => ({ value: `team:${t.id}`, label: `${t.name} (team)` }))
    ],
    [members, teams]
  );
  const batchUpdate = useBatchUpdateEntities(workspaceId);
  const submitProposal = useSubmitEntityChangeApproval(workspaceId);
  const submitBulkProposal = useSubmitBulkEntityChangeApproval(workspaceId);

  // Reference and typedRelation cells pick from entities of the schemas their field allows
  const typedRelationFields = useMemo(
    () => schema.fields.filter(f => f.type === 'typedRelation' && !f.archived),
    [schema]
  );
  const targetsOfField = useCallback(
    (field: EntitySchema['fields'][number]): string[] | 'any' => {
      if (field.type !== 'typedRelation') return 'any';
      const relationSchema = relationSchemas.find(r => r.id === field.relationSchemaId);
      const far = field.direction === 'in' ? relationSchema?.out : relationSchema?.in;
      return far?.schemaIds ?? 'any';
    },
    [relationSchemas]
  );
  const optionSchemaIds = useMemo(() => {
    const ids = new Set<string>();
    for (const field of schema.fields) {
      if (field.type === 'reference' || field.type === 'containment') ids.add(field.schemaId);
      if (field.type === 'typedRelation') {
        const targets = targetsOfField(field);
        for (const id of targets === 'any' ? schemas.map(s => s.id) : targets) ids.add(id);
      }
    }
    return [...ids];
  }, [schema, schemas, targetsOfField]);

  const optionResults = useQueries({
    queries: optionSchemaIds.map(id => entitiesBySchemaQuery(workspaceId, id))
  });
  const optionsBySchema = useMemo(() => {
    const map = new Map<string, { value: string; label: string }[]>();
    optionSchemaIds.forEach((id, i) => {
      map.set(
        id,
        (optionResults[i]?.data ?? []).map(e => ({ value: e._uid, label: e._name ?? e._slug }))
      );
    });
    return map;
  }, [optionSchemaIds, optionResults]);

  const relationResults = useQueries({
    queries: typedRelationFields.map(field =>
      relationsQuery(workspaceId, {
        schemaId: field.type === 'typedRelation' ? field.relationSchemaId : '',
        limit: 5000
      })
    )
  });
  const relationIndex = useMemo(() => {
    const index = new Map<string, Map<string, OwnedRelation[]>>();
    typedRelationFields.forEach((field, i) => {
      if (field.type !== 'typedRelation') return;
      const byOwner = new Map<string, OwnedRelation[]>();
      for (const relation of relationResults[i]?.data?.items ?? []) {
        const owner = field.direction === 'in' ? relation._in.id : relation._out.id;
        const other = field.direction === 'in' ? relation._out.id : relation._in.id;
        byOwner.set(owner, [
          ...(byOwner.get(owner) ?? []),
          { uid: relation._uid, otherEntityId: other }
        ]);
      }
      index.set(field.id, byOwner);
    });
    return index;
  }, [typedRelationFields, relationResults]);

  const context = useMemo<EntityGridContext>(
    () => ({
      enums,
      teams,
      lifecycleStates,
      typedRelationTargets: targetsOfField,
      principalOptions,
      entityOptions: schemaIds =>
        (schemaIds === 'any' ? optionSchemaIds : schemaIds).flatMap(
          id => optionsBySchema.get(id) ?? []
        ),
      relations: (fieldId, entityId) => relationIndex.get(fieldId)?.get(entityId) ?? [],
      getFieldAccess: field => fieldGroupAccessInSchema(schema, field, getFieldGroupAccess)
    }),
    [
      enums,
      teams,
      lifecycleStates,
      targetsOfField,
      principalOptions,
      optionSchemaIds,
      optionsBySchema,
      relationIndex,
      schema,
      getFieldGroupAccess
    ]
  );
  const specs = useMemo(() => buildEntityGridColumns(schema, context), [schema, context]);
  const specById = useMemo(() => new Map(specs.map(s => [s.id, s])), [specs]);
  const rowById = useMemo(() => new Map(rows.map(r => [r._uid, r])), [rows]);

  const getSaved = useCallback(
    (rowId: string, columnId: string) => {
      const row = rowById.get(rowId);
      return row ? specById.get(columnId)?.read(row) : undefined;
    },
    [rowById, specById]
  );
  const validate = useCallback(
    (_rowId: string, columnId: string, value: unknown) => specById.get(columnId)?.validate(value),
    [specById]
  );
  const getRowVersion = useCallback(
    (rowId: string) => {
      const row = rowById.get(rowId);
      return row ? (row._version ?? 1) : undefined;
    },
    [rowById]
  );
  const grid = useStagedGridEdits({ getSaved, getRowVersion, validate });

  const columns = useMemo<DataTableColumn<GridRow>[]>(
    () =>
      specs.map(spec => ({
        id: spec.id,
        header: spec.label,
        size: spec.sticky ? 240 : 160,
        minSize: 80,
        accessorFn: (row: GridRow) =>
          row._staged && spec.id in row._staged ? row._staged[spec.id] : spec.read(row),
        cell: ({ getValue }) => {
          const text = spec.format(getValue());
          return (
            <span className={styles.cellText} title={text || undefined}>
              {text}
            </span>
          );
        },
        meta: {
          label: spec.label,
          editor: spec.editor,
          options: spec.options,
          numeric: spec.numeric,
          sticky: spec.sticky,
          width: spec.sticky ? 220 : undefined,
          editable: (row: GridRow) => spec.editable && row.canEdit !== false,
          validate: (value: unknown) => spec.validate(value)
        }
      })),
    [specs]
  );

  // The table caches cell values per row, so edited rows are replaced by new objects carrying their
  // staged values; that is what makes the edit visible straight away.
  const data = useMemo<GridRow[]>(
    () => rows.map(r => (grid.staged[r._uid] ? { ...r, _staged: grid.staged[r._uid] } : r)),
    [rows, grid.staged]
  );

  const [summary, setSummary] = useState<SaveSummary | null>(null);
  const [pasteProblems, setPasteProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    setSummary(null);
    const results: RowResult[] = [];
    try {
      const direct: EntityBatchPatch[] = [];
      const approval: {
        entity: EntityRecord;
        version: number;
        changes: Record<string, unknown>;
      }[] = [];
      for (const id of grid.dirtyRowIds) {
        const entity = rowById.get(id);
        const version = grid.baseVersions[id];
        if (!entity || version === undefined) continue;
        if (entity.canEdit === false) {
          results.push({ id, status: 'skipped', message: 'No edit permission' });
          continue;
        }
        const changes = buildRowChanges(specs, entity, grid.staged[id] ?? {});
        if (entityRequiresApproval(entity, schemaMap)) approval.push({ entity, version, changes });
        else direct.push({ id, version, changes });
      }

      if (direct.length > 0) {
        const response = await batchUpdate.mutateAsync(direct);
        results.push(...response.results);
      }

      let proposed = 0;
      const approvalRows = approval.filter(a => {
        if (a.changes['_relations']) {
          results.push({
            id: a.entity._uid,
            status: 'skipped',
            message: 'Relation changes on entities that need approval are made on the entity'
          });
          return false;
        }
        return true;
      });
      const members = (
        await Promise.all(
          approvalRows.map(async ({ entity, version, changes }) => {
            try {
              const full = await orpcClient.entities.get({
                params: { workspace: workspaceId, id: entity._uid }
              });
              if ((full._version ?? 1) !== version) {
                results.push({
                  id: entity._uid,
                  status: 'conflict',
                  message: 'The entity was changed by someone else after it was loaded'
                });
                return undefined;
              }
              return {
                entityId: entity._uid,
                baseVersion: version,
                proposedState: {
                  ...buildBaseMutationBody(full, schemaMap.get(entity._schema.id)?.schema),
                  ...changes
                }
              };
            } catch (error) {
              results.push({
                id: entity._uid,
                status: 'invalid',
                message: error instanceof Error ? error.message : 'Failed to load entity'
              });
              return undefined;
            }
          })
        )
      ).filter(member => member !== undefined);
      const [firstMember] = members;
      if (firstMember) {
        try {
          if (members.length === 1) await submitProposal.mutateAsync(firstMember);
          else await submitBulkProposal.mutateAsync({ members });
          proposed = members.length;
          for (const { entityId } of members) {
            results.push({ id: entityId, status: 'applied' });
          }
        } catch (error) {
          for (const { entityId } of members) {
            results.push({
              id: entityId,
              status: 'invalid',
              message: error instanceof Error ? error.message : 'Failed to submit change proposal'
            });
          }
        }
      }

      grid.settle(results);
      setSummary({
        applied: results.filter(r => r.status === 'applied').length - proposed,
        proposed,
        problems: results.filter(r => r.status !== 'applied').length
      });
      await invalidateEntityQueries(queryClient, workspaceId);
    } catch (error) {
      grid.settle(
        grid.dirtyRowIds.map(id => ({
          id,
          status: 'invalid' as const,
          message: error instanceof Error ? error.message : 'Failed to save'
        }))
      );
      setSummary({ applied: 0, proposed: 0, problems: grid.dirtyRowIds.length });
    } finally {
      setSaving(false);
    }
  };

  const problemCount = Object.keys(grid.issues).length;
  const blocked = grid.hasErrors || saving;

  return (
    <>
      <div className={styles.bar}>
        <Button
          size="xs"
          variant="primary"
          disabled={grid.dirtyCellCount === 0 || blocked}
          onClick={save}
        >
          {saving ? 'Saving…' : `Save${grid.dirtyCellCount > 0 ? ` (${grid.dirtyCellCount})` : ''}`}
        </Button>
        <Button
          size="xs"
          variant="secondary"
          disabled={grid.dirtyCellCount === 0 || saving}
          onClick={() => {
            grid.discard();
            setSummary(null);
          }}
        >
          Discard
        </Button>
        <span className={`${styles.status} ${problemCount > 0 ? styles.statusProblem : ''}`}>
          {summary
            ? [
                summary.applied > 0 ? `${summary.applied} saved` : null,
                summary.proposed > 0 ? `${summary.proposed} sent for approval` : null,
                summary.problems > 0 ? `${summary.problems} not saved` : null
              ]
                .filter(Boolean)
                .join(' · ')
            : grid.hasErrors
              ? 'Fix the highlighted cells to save'
              : 'Paste from a spreadsheet, or select cells and press Ctrl+D to fill down'}
          {pasteProblems.length > 0 && ` · ${pasteProblems.length} pasted values skipped`}
        </span>
        <span className={styles.spacer} />
        <Button
          size="xs"
          variant="icon-only"
          icon={<TbX size={14} />}
          aria-label="Close grid editing"
          title="Close grid editing"
          disabled={saving}
          onClick={onExit}
        />
      </div>
      <DataTable
        scroll
        scrollY
        resizable
        stickyHeader
        columns={columns}
        data={data}
        getRowId={row => row._uid}
        cellSelection
        virtualRows={{ rowHeight: ROW_HEIGHT }}
        onCellsEdit={
          saving
            ? undefined
            : edits => {
                setPasteProblems([]);
                grid.edit(edits);
              }
        }
        isCellDirty={grid.isDirty}
        getCellError={grid.getError}
        onPasteRejected={rejected => setPasteProblems(rejected.map(r => r.error))}
      />
    </>
  );
};
