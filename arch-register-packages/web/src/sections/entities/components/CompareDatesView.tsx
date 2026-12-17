import type { EntityQuery } from '@arch-register/api-types/entityQueryIR';
import type { FilterCondition } from '@arch-register/api-types/viewContract';
import type { EntitySchema } from '@arch-register/api-types/schemaContract';
import type { WorkspaceLifecycleState } from '@arch-register/api-types/workspaceContract';
import type { WorkspaceTeam } from '@arch-register/api-types/workspaceConfigContract';
import { useMemo } from 'react';
import { EmptyState } from '../../../components/EmptyState';
import { formatDate } from '../../../utils/dateFormat';
import { useEntityLandscapeDiff } from '../../../hooks/useEntities';
import { useRelationSchemas } from '../../../hooks/useRelationSchemas';
import { LandscapeDiffTable } from './LandscapeDiffTable';
import styles from './CompareDatesView.module.css';

export const CompareDatesView = ({
  workspaceId,
  projectId,
  projectScope,
  collectionId,
  q,
  conditions,
  entityQuery,
  targetDate,
  includePlannedChanges,
  includeOverdueChanges,
  schemas,
  lifecycleStates,
  teams,
  missingDateSubtitle = 'Use the date picker above to see what changes between now and a chosen date, including all planned changes across projects.'
}: {
  workspaceId: string;
  projectId?: string;
  projectScope: 'project' | 'all';
  collectionId?: string | null;
  q: string;
  conditions: FilterCondition[];
  entityQuery?: EntityQuery | null;
  targetDate?: string;
  includePlannedChanges: boolean;
  includeOverdueChanges: boolean;
  schemas: EntitySchema[];
  lifecycleStates: WorkspaceLifecycleState[];
  teams: WorkspaceTeam[];
  /** Shown when no target date is set; override where the date is not picked in the view itself. */
  missingDateSubtitle?: string;
}) => {
  const schemaMap = useMemo(
    () =>
      new Map(
        schemas.map(schema => [schema.id, { color: schema.color ?? '#888', icon: schema.icon }])
      ),
    [schemas]
  );
  const { data: relationSchemas = [] } = useRelationSchemas(workspaceId, true);
  const relationSchemaMap = useMemo(
    () =>
      new Map(
        relationSchemas.map(schema => [
          schema.id,
          { color: schema.color ?? '#888', icon: schema.icon }
        ])
      ),
    [relationSchemas]
  );
  const filters = useMemo(
    () => ({
      q: q || undefined,
      conditions: conditions.length > 0 ? conditions : undefined,
      projectId,
      projectScope: projectId ? projectScope : undefined,
      collectionId: collectionId ?? undefined
    }),
    [q, conditions, projectId, projectScope, collectionId]
  );

  // A date in the past is compared forward to today ("what changed since"), so added/removed/
  // changed read naturally; a future date is compared from today ("what changes by").
  const isPast = targetDate != null && targetDate < new Date().toISOString().slice(0, 10);

  const states = useMemo(() => {
    if (!targetDate) return null;
    const now = {
      asOf: new Date().toISOString(),
      includePlannedChanges: false,
      includeOverdueChanges: false,
      ...filters
    };
    if (isPast) {
      return {
        from: {
          asOf: targetDate,
          includePlannedChanges: false,
          includeOverdueChanges: false,
          ...filters
        },
        to: now
      };
    }
    return {
      from: now,
      to: { asOf: targetDate, includePlannedChanges, includeOverdueChanges, ...filters }
    };
  }, [targetDate, isPast, includePlannedChanges, includeOverdueChanges, filters]);

  const { data: diff, isLoading } = useEntityLandscapeDiff(
    workspaceId,
    states?.from ?? null,
    states?.to ?? null
  );

  if (entityQuery) {
    return (
      <div className={styles.wrap}>
        <EmptyState
          title="Diff view doesn't support the advanced query editor"
          subtitle="Clear the structured query to compare entities against a future date."
        />
      </div>
    );
  }

  if (!targetDate) {
    return (
      <div className={styles.wrap}>
        <EmptyState title="Pick a date to compare against" subtitle={missingDateSubtitle} />
      </div>
    );
  }

  if (isLoading || !diff) {
    return <div className={styles.wrap}>Loading…</div>;
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.header}>
        <div className={styles.headerTitle}>
          {isPast ? 'What changed since' : 'What changes by'} {formatDate(targetDate)}
        </div>
        <div className={styles.headerCounts}>
          {diff.added.length} added &middot; {diff.removed.length} removed &middot;{' '}
          {diff.changed.length} changed
          {(diff.relations.added.length > 0 ||
            diff.relations.removed.length > 0 ||
            diff.relations.changed.length > 0) && (
            <>
              {' '}
              &middot; {diff.relations.added.length} relations added &middot;{' '}
              {diff.relations.removed.length} relations removed &middot;{' '}
              {diff.relations.changed.length} relations changed
            </>
          )}
        </div>
      </div>

      <LandscapeDiffTable
        diff={diff}
        schemaMap={schemaMap}
        schemas={schemas}
        relationSchemaMap={relationSchemaMap}
        relationSchemas={relationSchemas}
        lifecycleStates={lifecycleStates}
        teams={teams}
      />
    </div>
  );
};
