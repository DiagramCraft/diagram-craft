import type {
  ActivityTrendBucket,
  WorkspaceAnalytics,
  WorkspaceLifecycleBreakdown
} from '@arch-register/api-types/analyticsContract';
import type { AuthorizationContext } from '@arch-register/permissions';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';
import { filterVisibleEntities, requireWorkspaceCapability } from '../auth/authorization';
import { runAuthorizedOperation } from '../operation';
import type { EntityDbResult, SchemaDbResult } from '../catalog/db/catalogDatabase';
import type { LifecycleStateDbResult } from '../workspace/db/workspaceDatabase';
import { listAllCatalogEntities } from '../catalog/entityLoader';
import type { AuditLogSummaryDbResult } from '../audit/db/auditDatabase';
import { computeEntityCompleteness } from '../../utils/completeness';

const roundPercent = (count: number, total: number) =>
  total === 0 ? 0 : Math.round((count / total) * 1000) / 10;

const makeLifecycleBucket = (
  lifecycleId: string | null,
  label: string,
  color: string | null,
  count: number,
  total: number
) => ({
  lifecycleId,
  label,
  color,
  count,
  percent: roundPercent(count, total)
});

const summarizeCompleteness = (scores: number[]) => {
  let above80Count = 0;
  let below50Count = 0;
  let between50And79Count = 0;

  for (const score of scores) {
    if (score < 50) below50Count++;
    else if (score < 80) between50And79Count++;
    else above80Count++;
  }

  return { below50Count, between50And79Count, above80Count };
};

const dayMs = 24 * 60 * 60 * 1000;

const startOfUtcDay = (date: Date) =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

export const computeActivityTrend = (
  auditRows: AuditLogSummaryDbResult[],
  days: number,
  now = new Date()
): ActivityTrendBucket[] => {
  const today = startOfUtcDay(now);
  const firstDay = new Date(today.getTime() - (days - 1) * dayMs);
  const buckets = Array.from({ length: days }, (_, index) => {
    const start = new Date(firstDay.getTime() + index * dayMs);
    return {
      date: start.toISOString().slice(0, 10),
      startDate: start.toISOString(),
      endDate: new Date(start.getTime() + dayMs - 1).toISOString(),
      created: 0,
      updated: 0
    };
  });
  const bucketByDate = new Map(buckets.map(bucket => [bucket.date, bucket]));

  for (const row of auditRows) {
    if (row.entity_type !== 'entity' || (row.operation !== 'create' && row.operation !== 'update'))
      continue;
    const bucket = bucketByDate.get(row.timestamp.toISOString().slice(0, 10));
    if (bucket) bucket[row.operation === 'create' ? 'created' : 'updated']++;
  }

  return buckets;
};

const buildLifecycleBuckets = (
  sortedStates: LifecycleStateDbResult[],
  counts: Map<string | null, number>,
  total: number
) => [
  ...sortedStates.map(state =>
    makeLifecycleBucket(state.id, state.label, state.color, counts.get(state.id) ?? 0, total)
  ),
  makeLifecycleBucket(null, 'Unassigned', null, counts.get(null) ?? 0, total)
];

export const computeLifecycleBreakdown = (
  entities: Pick<EntityDbResult, 'lifecycle'>[],
  lifecycleStates: LifecycleStateDbResult[]
): WorkspaceLifecycleBreakdown => {
  const counts = new Map<string | null, number>();
  for (const entity of entities) {
    counts.set(entity.lifecycle, (counts.get(entity.lifecycle) ?? 0) + 1);
  }
  return {
    totalEntities: entities.length,
    lifecycleBreakdown: buildLifecycleBuckets(
      [...lifecycleStates].sort((a, b) => a.sort_order - b.sort_order),
      counts,
      entities.length
    )
  };
};

export const computeWorkspaceAnalytics = (
  entities: EntityDbResult[],
  schemas: SchemaDbResult[],
  lifecycleStates: LifecycleStateDbResult[],
  staleAfterDays = 90,
  auditRows: AuditLogSummaryDbResult[] = [],
  now = new Date(),
  authCtx: AuthorizationContext | null = null
): WorkspaceAnalytics => {
  const totalEntities = entities.length;
  const lifecycleStatesSorted = [...lifecycleStates].sort((a, b) => a.sort_order - b.sort_order);
  const schemaById = new Map(schemas.map(schema => [schema.id, schema]));
  const completenessScores = entities.map(entity => {
    const schema = schemaById.get(entity.schema_id);
    return schema ? computeEntityCompleteness(entity, schema, authCtx) : null;
  });
  const completenessByEntityId = new Map(
    entities.map((entity, index) => [entity.id, completenessScores[index]])
  );
  const completenessAvailable = completenessScores.every(score => score !== null);
  const visibleCompletenessScores = completenessScores.filter(
    (score): score is number => score !== null
  );

  // Single pass: group entities by schema and count by lifecycle
  const entitiesBySchema = new Map<string, EntityDbResult[]>();
  const lifecycleCounts = new Map<string | null, number>();
  let entitiesWithOwner = 0;

  for (const entity of entities) {
    const arr = entitiesBySchema.get(entity.schema_id);
    if (arr) arr.push(entity);
    else entitiesBySchema.set(entity.schema_id, [entity]);

    lifecycleCounts.set(entity.lifecycle, (lifecycleCounts.get(entity.lifecycle) ?? 0) + 1);

    if (entity.owner != null) entitiesWithOwner++;
  }

  const lifecycleBreakdown = buildLifecycleBuckets(
    lifecycleStatesSorted,
    lifecycleCounts,
    totalEntities
  );

  const summaryCompleteness = completenessAvailable
    ? summarizeCompleteness(visibleCompletenessScores)
    : null;

  const coverage = schemas
    .map(schema => {
      const schemaEntities = entitiesBySchema.get(schema.id) ?? [];
      const schemaLifecycleCounts = new Map<string | null, number>();
      for (const e of schemaEntities) {
        schemaLifecycleCounts.set(e.lifecycle, (schemaLifecycleCounts.get(e.lifecycle) ?? 0) + 1);
      }
      return {
        schemaId: schema.id,
        schemaName: schema.name,
        totalCount: schemaEntities.length,
        lifecycleBuckets: [
          ...lifecycleStatesSorted.map(state =>
            makeLifecycleBucket(
              state.id,
              state.label,
              state.color,
              schemaLifecycleCounts.get(state.id) ?? 0,
              schemaEntities.length
            )
          ),
          makeLifecycleBucket(
            null,
            'Unassigned',
            null,
            schemaLifecycleCounts.get(null) ?? 0,
            schemaEntities.length
          )
        ].map(bucket => ({ ...bucket, schemaId: schema.id }))
      };
    })
    .sort((a, b) => b.totalCount - a.totalCount || a.schemaName.localeCompare(b.schemaName));

  const ownershipGaps = schemas
    .map(schema => {
      const schemaEntities = entitiesBySchema.get(schema.id) ?? [];
      let missingOwnerCount = 0;
      for (const e of schemaEntities) {
        if (e.owner == null) missingOwnerCount++;
      }
      return {
        schemaId: schema.id,
        schemaName: schema.name,
        totalCount: schemaEntities.length,
        missingOwnerCount,
        missingOwnerPercent: roundPercent(missingOwnerCount, schemaEntities.length)
      };
    })
    .sort(
      (a, b) =>
        b.missingOwnerCount - a.missingOwnerCount ||
        b.missingOwnerPercent - a.missingOwnerPercent ||
        a.schemaName.localeCompare(b.schemaName)
    );

  const completeness = completenessAvailable
    ? schemas
        .map(schema => {
          const schemaEntities = entitiesBySchema.get(schema.id) ?? [];
          return {
            schemaId: schema.id,
            schemaName: schema.name,
            totalCount: schemaEntities.length,
            ...summarizeCompleteness(
              schemaEntities.map(entity => completenessByEntityId.get(entity.id)!)
            )
          };
        })
        .sort((a, b) => b.totalCount - a.totalCount || a.schemaName.localeCompare(b.schemaName))
    : null;

  const schemaUtilization = schemas
    .map(schema => ({
      schemaId: schema.id,
      schemaName: schema.name,
      count: entitiesBySchema.get(schema.id)?.length ?? 0
    }))
    .sort((a, b) => b.count - a.count || a.schemaName.localeCompare(b.schemaName));

  const cutoffAt = new Date(now.getTime() - staleAfterDays * 24 * 60 * 60 * 1000);
  const staleEntityIds = new Set(
    entities
      .filter(entity => {
        const lastAttestedAt = entity.last_attested_at ?? null;
        const lastActivity =
          lastAttestedAt !== null && lastAttestedAt > entity.updated_at
            ? lastAttestedAt
            : entity.updated_at;
        return lastActivity < cutoffAt;
      })
      .map(entity => entity.id)
  );
  const stale = {
    thresholdDays: staleAfterDays,
    cutoffAt: cutoffAt.toISOString(),
    totalCount: staleEntityIds.size,
    percent: roundPercent(staleEntityIds.size, totalEntities),
    schemas: schemas
      .map(schema => {
        const schemaEntities = entitiesBySchema.get(schema.id) ?? [];
        const staleCount = schemaEntities.filter(entity => staleEntityIds.has(entity.id)).length;
        return {
          schemaId: schema.id,
          schemaName: schema.name,
          totalCount: schemaEntities.length,
          staleCount,
          stalePercent: roundPercent(staleCount, schemaEntities.length)
        };
      })
      .sort((a, b) => b.staleCount - a.staleCount || a.schemaName.localeCompare(b.schemaName))
  };

  return {
    summary: {
      totalEntities,
      percentWithOwner: roundPercent(entitiesWithOwner, totalEntities),
      percentCompleteness80Plus:
        summaryCompleteness == null
          ? null
          : roundPercent(summaryCompleteness.above80Count, totalEntities)
    },
    lifecycleBreakdown,
    coverage,
    ownershipGaps,
    completeness,
    schemaUtilization,
    activityTrends: {
      days30: computeActivityTrend(auditRows, 30, now),
      days90: computeActivityTrend(auditRows, 90, now)
    },
    stale
  };
};

export const getWorkspaceLifecycle = async (
  db: DatabaseAdapter,
  workspace: string,
  event: AuthenticatedEvent
): Promise<WorkspaceLifecycleBreakdown> => {
  return runAuthorizedOperation({
    db,
    event,
    scope: { kind: 'entity', workspace },
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.audit');

      const [entities, lifecycleStates] = await Promise.all([
        listAllCatalogEntities(db, ws),
        db.workspace.listLifecycleStates(ws)
      ]);

      return computeLifecycleBreakdown(filterVisibleEntities(authCtx, entities), lifecycleStates);
    }
  });
};

export const getWorkspaceAnalytics = async (
  db: DatabaseAdapter,
  workspace: string,
  event: AuthenticatedEvent,
  staleAfterDays = 90
): Promise<WorkspaceAnalytics> => {
  return runAuthorizedOperation({
    db,
    event,
    scope: { kind: 'entity', workspace },
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.audit');

      const [entities, schemas, lifecycleStates, auditRows] = await Promise.all([
        listAllCatalogEntities(db, ws),
        db.catalog.listSchemas(ws),
        db.workspace.listLifecycleStates(ws),
        db.audit.listAuditLogSummaries(ws, new Date(Date.now() - 90 * dayMs))
      ]);

      return computeWorkspaceAnalytics(
        filterVisibleEntities(authCtx, entities),
        schemas,
        lifecycleStates,
        staleAfterDays,
        auditRows,
        new Date(),
        authCtx
      );
    }
  });
};
