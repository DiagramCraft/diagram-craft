import { useCallback, useMemo, useState } from 'react';
import type { CellEdit } from './DataTable';

// Pending edits per row and column. Only cells whose value differs from the saved one are kept.
export type StagedEdits = Record<string, Record<string, unknown>>;

export type RowResultStatus = 'applied' | 'skipped' | 'conflict' | 'approval-required' | 'invalid';

// What a save reports for one row (mirrors the batch-update endpoints)
export type RowResult = { id: string; status: RowResultStatus; message?: string };

// Rows that were not applied stay staged and carry the reason of their last save attempt
export type RowIssues = Record<string, { status: RowResultStatus; message?: string }>;

// Empty text and empty lists are the same as no value: a cell that is opened and left blank is not a change
const normalize = (value: unknown): unknown =>
  value === undefined || value === '' || (Array.isArray(value) && value.length === 0)
    ? null
    : value;

const sameValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));

// Merges edits into the pending map; editing a cell back to its saved value drops the change
export const stageEdits = (
  staged: StagedEdits,
  edits: CellEdit[],
  getSaved: (rowId: string, columnId: string) => unknown
): StagedEdits => {
  const next: StagedEdits = { ...staged };
  for (const { rowId, columnId, value } of edits) {
    const columns = { ...next[rowId] };
    if (sameValue(value, getSaved(rowId, columnId))) delete columns[columnId];
    else columns[columnId] = value;
    if (Object.keys(columns).length === 0) delete next[rowId];
    else next[rowId] = columns;
  }
  return next;
};

// Applies a save's per-row results: applied rows leave the pending map, the rest stay with their
// issue; an issue is cleared again once the row is edited or applied.
export const settleResults = (
  staged: StagedEdits,
  issues: RowIssues,
  results: RowResult[]
): { staged: StagedEdits; issues: RowIssues } => {
  const nextStaged = { ...staged };
  const nextIssues = { ...issues };
  for (const result of results) {
    if (result.status === 'applied') {
      delete nextStaged[result.id];
      delete nextIssues[result.id];
    } else {
      nextIssues[result.id] = { status: result.status, message: result.message };
    }
  }
  return { staged: nextStaged, issues: nextIssues };
};

export const countStagedCells = (staged: StagedEdits): number =>
  Object.values(staged).reduce((n, columns) => n + Object.keys(columns).length, 0);

type Options = {
  // Saved value of a cell, used to detect edits that revert to the original
  getSaved: (rowId: string, columnId: string) => unknown;
  getRowVersion: (rowId: string) => number | undefined;
  // Error for a pending value, or null/undefined when valid; invalid cells block saving
  validate?: (rowId: string, columnId: string, value: unknown) => string | null | undefined;
};

type State = { staged: StagedEdits; issues: RowIssues; baseVersions: Record<string, number> };
const EMPTY: State = { staged: {}, issues: {}, baseVersions: {} };

export const useStagedGridEdits = ({ getSaved, getRowVersion, validate }: Options) => {
  const [{ staged, issues, baseVersions }, setState] = useState<State>(EMPTY);

  const edit = useCallback(
    (edits: CellEdit[]) =>
      setState(prev => {
        // Editing a row again supersedes the outcome of its previous save attempt
        const nextIssues = { ...prev.issues };
        const nextStaged = stageEdits(prev.staged, edits, getSaved);
        const nextVersions = { ...prev.baseVersions };
        for (const { rowId } of edits) {
          delete nextIssues[rowId];
          if (!nextStaged[rowId]) {
            delete nextVersions[rowId];
          } else if (nextVersions[rowId] === undefined) {
            const version = getRowVersion(rowId);
            if (version !== undefined) nextVersions[rowId] = version;
          }
        }
        return { staged: nextStaged, issues: nextIssues, baseVersions: nextVersions };
      }),
    [getSaved, getRowVersion]
  );

  const errors = useMemo(() => {
    const result: Record<string, Record<string, string>> = {};
    if (!validate) return result;
    for (const [rowId, columns] of Object.entries(staged)) {
      for (const [columnId, value] of Object.entries(columns)) {
        const error = validate(rowId, columnId, value);
        if (error) (result[rowId] ??= {})[columnId] = error;
      }
    }
    return result;
  }, [staged, validate]);

  const discard = useCallback(() => setState(EMPTY), []);

  const settle = useCallback(
    (results: RowResult[]) =>
      setState(prev => {
        const nextVersions = { ...prev.baseVersions };
        for (const result of results) {
          if (result.status === 'applied') delete nextVersions[result.id];
        }
        return { ...settleResults(prev.staged, prev.issues, results), baseVersions: nextVersions };
      }),
    []
  );

  const discardRows = useCallback(
    (rowIds: string[]) =>
      setState(prev => {
        const nextStaged = { ...prev.staged };
        const nextIssues = { ...prev.issues };
        const nextVersions = { ...prev.baseVersions };
        for (const id of rowIds) {
          delete nextStaged[id];
          delete nextIssues[id];
          delete nextVersions[id];
        }
        return { staged: nextStaged, issues: nextIssues, baseVersions: nextVersions };
      }),
    []
  );

  return {
    staged,
    issues,
    baseVersions,
    errors,
    edit,
    discard,
    discardRows,
    settle,
    dirtyCellCount: countStagedCells(staged),
    dirtyRowIds: Object.keys(staged),
    hasErrors: Object.keys(errors).length > 0,
    isDirty: (rowId: string, columnId: string) => staged[rowId]?.[columnId] !== undefined,
    getError: (rowId: string, columnId: string) =>
      errors[rowId]?.[columnId] ??
      (staged[rowId]?.[columnId] !== undefined ? issues[rowId]?.message : undefined) ??
      null
  };
};
