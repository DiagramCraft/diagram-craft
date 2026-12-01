import { useCallback, useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { TbX } from 'react-icons/tb';
import { Button } from '@diagram-craft/app-components/Button';
import type { RelationRecord } from '@arch-register/api-types/relationContract';
import type { RelationSchema } from '@arch-register/api-types/relationSchemaContract';
import type { WorkspaceTeam } from '@arch-register/api-types/workspaceConfigContract';
import type { WorkspaceLifecycleState } from '@arch-register/api-types/workspaceContract';
import { useWorkspaceAuthorization } from '../../auth/WorkspaceAuthorizationContext';
import { DataTable, type DataTableColumn } from '../../components/table/DataTable';
import { useStagedGridEdits } from '../../components/table/useStagedGridEdits';
import { useBatchUpdateRelations } from '../../hooks/useRelations';
import { entitiesBySchemaQuery } from '../../queries/entities';
import { fieldGroupAccessInSchema } from '../entities/components/bulkEditFields';
import { buildRowChanges } from '../entities/components/entityGridColumns';
import styles from '../entities/components/EntityGrid.module.css';
import { buildRelationGridColumns, type RelationGridContext } from './relationGridColumns';

type GridRow = RelationRecord & { _staged?: Record<string, unknown> };

type Props = {
  workspaceId: string;
  schema: RelationSchema;
  rows: RelationRecord[];
  teams: WorkspaceTeam[];
  lifecycleStates: WorkspaceLifecycleState[];
  onExit: () => void;
};

const ROW_HEIGHT = 37;

export const RelationGrid = ({
  workspaceId,
  schema,
  rows,
  teams,
  lifecycleStates,
  onExit
}: Props) => {
  const { getFieldGroupAccess } = useWorkspaceAuthorization(workspaceId);
  const batchUpdate = useBatchUpdateRelations(workspaceId);

  // entityRelation cells pick from the entities of the schema their field points to
  const optionSchemaIds = useMemo(
    () => [
      ...new Set(
        schema.fields.flatMap(field => (field.type === 'entityRelation' ? [field.schemaId] : []))
      )
    ],
    [schema]
  );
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
  const context = useMemo<RelationGridContext>(
    () => ({
      teams,
      lifecycleStates,
      entityOptions: id => optionsBySchema.get(id) ?? [],
      getFieldAccess: field => fieldGroupAccessInSchema(schema, field, getFieldGroupAccess)
    }),
    [teams, lifecycleStates, optionsBySchema, schema, getFieldGroupAccess]
  );
  const specs = useMemo(() => buildRelationGridColumns(schema, context), [schema, context]);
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
  const getRowVersion = useCallback((rowId: string) => rowById.get(rowId)?._version, [rowById]);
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
          editor: spec.editable ? spec.editor : undefined,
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

  const [saving, setSaving] = useState(false);
  const [summary, setSummary] = useState<{ applied: number; problems: number } | null>(null);
  const [pasteProblems, setPasteProblems] = useState<string[]>([]);

  const save = async () => {
    setSaving(true);
    setSummary(null);
    const ids = grid.dirtyRowIds;
    try {
      const patches = ids.flatMap(id => {
        const relation = rowById.get(id);
        const version = grid.baseVersions[id];
        return relation && version !== undefined
          ? [
              {
                id,
                version,
                changes: buildRowChanges(specs, relation, grid.staged[id] ?? {})
              }
            ]
          : [];
      });
      const { results } = await batchUpdate.mutateAsync(patches);
      grid.settle(results);
      setSummary({
        applied: results.filter(r => r.status === 'applied').length,
        problems: results.filter(r => r.status !== 'applied').length
      });
    } catch (error) {
      grid.settle(
        ids.map(id => ({
          id,
          status: 'invalid' as const,
          message: error instanceof Error ? error.message : 'Failed to save'
        }))
      );
      setSummary({ applied: 0, problems: ids.length });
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
                summary.problems > 0 ? `${summary.problems} not saved` : null
              ]
                .filter(Boolean)
                .join(' · ')
            : grid.hasErrors
              ? 'Fix the highlighted cells to save'
              : 'Endpoints cannot be changed; paste from a spreadsheet or press Ctrl+D to fill down'}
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
