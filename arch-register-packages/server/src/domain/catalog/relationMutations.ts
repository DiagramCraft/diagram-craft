import { randomUUID } from 'node:crypto';
import type { DatabaseAdapter } from '../../db/database';
import type { RelationDbCreate, RelationDbResult, RelationDbUpdate } from './db/relationDatabase';
import type { EntityVersionKind } from './db/catalogDatabase';
import { logAudit, computeChanges } from '../audit/db/auditLogging';
import {
  flattenRelationAuditFields,
  relationAuditContext,
  relationToBaseState,
  assertTypedRelationCardinality,
  assertRelationEndpointPairUniqueness
} from './relationHelpers';
import { assertCatalogMutationTransaction } from './mutationTransaction';
import { DatabaseError } from '../../db/database';
import { throwRelationConstraintError } from './relationConstraintErrors';
import { materializeDerivedFields } from '../derived/derivedFields';
import {
  loadDerivedEnumValues,
  recalculateEntityDerivedFields
} from '../derived/derivedRecalculation';
import { assertEntityGraphValid, validateEntityGraph } from './entityValidationRules';

export const RELATION_AUTOSAVE_KEEP_COUNT = 50;

export type RelationMutationActor = {
  id: string;
  displayName?: string | null;
};

type CreateRelationWithAuditParams = {
  workspace: string;
  relation: RelationDbCreate;
  actor: RelationMutationActor;
  auditMetadata?: Record<string, unknown>;
  skipTypedRelationCardinalityValidation?: boolean;
};

type UpdateRelationWithAuditParams = {
  workspace: string;
  relationId: string;
  previous: RelationDbResult;
  next: RelationDbUpdate;
  actor: RelationMutationActor;
  auditMetadata?: Record<string, unknown>;
  versionKind?: EntityVersionKind;
  commitMessage?: string | null;
  appliedCaseRevisionId?: string | null;
  expectedVersion?: number;
};

type DeleteRelationWithAuditParams = {
  workspace: string;
  relation: RelationDbResult;
  actor: RelationMutationActor;
  versionNumber: number;
  auditMetadata?: Record<string, unknown>;
  skipTypedRelationCardinalityValidation?: boolean;
};

/**
 * Raw create + audit-log + version-snapshot for a relation instance, with no permission checks —
 * mirrors `createEntityWithAudit` (entityMutations.ts). Callers (`createWorkspaceRelation`,
 * `relationSyncOperations.ts`) are responsible for authorization before invoking this.
 */
export const createRelationWithAudit = async (
  db: DatabaseAdapter,
  params: CreateRelationWithAuditParams
): Promise<RelationDbResult> => {
  assertCatalogMutationTransaction(db);
  if (!params.skipTypedRelationCardinalityValidation) {
    await assertTypedRelationCardinality(db, params.workspace, [
      {
        relationSchemaId: params.relation.schema_id,
        inEntityId: params.relation.in_entity_id,
        outEntityId: params.relation.out_entity_id,
        delta: 1
      }
    ]);
  }
  await assertRelationEndpointPairUniqueness(db, params.workspace, [
    {
      relationSchemaId: params.relation.schema_id,
      inEntityId: params.relation.in_entity_id,
      outEntityId: params.relation.out_entity_id,
      delta: 1,
      relationId: params.relation.id
    }
  ]);
  const createSchema =
    typeof db.relation.getRelationSchema === 'function'
      ? await db.relation.getRelationSchema(params.workspace, params.relation.schema_id)
      : null;
  const relationInput = createSchema
    ? {
        ...params.relation,
        data: materializeDerivedFields(
          createSchema.fields,
          params.relation.data,
          { objectType: 'relation', objectId: params.relation.id },
          createSchema.groups ?? [],
          undefined,
          undefined,
          undefined,
          await loadDerivedEnumValues(db, params.workspace)
        )
      }
    : params.relation;
  const row = await db.relation.createRelation(relationInput);
  try {
    await db.relation.reserveRelationEndpointPairKey?.(params.workspace, {
      id: row.id,
      schema_id: row.schema_id,
      in_entity_id: row.in_entity_id,
      out_entity_id: row.out_entity_id
    });
  } catch (error) {
    if (!(error instanceof DatabaseError) || error.code !== 'unique') throw error;
    throwRelationConstraintError([
      {
        kind: 'endpoint_pair_unique',
        relation_schema_id: row.schema_id,
        in_entity_id: row.in_entity_id,
        out_entity_id: row.out_entity_id,
        existing_count: 1,
        projected_count: 2
      }
    ]);
  }

  const recalculated = await recalculateEntityDerivedFields(db, params.workspace, [
    row.in_entity_id,
    row.out_entity_id
  ]);
  const validation = await validateEntityGraph(db, params.workspace, [
    row.in_entity_id,
    row.out_entity_id
  ]);
  assertEntityGraphValid(validation);

  // Recalculation can materialize derived values without incrementing the relation version.
  const snapshotRow = recalculated ? await db.relation.getRelation(params.workspace, row.id) : row;
  if (snapshotRow == null) {
    throw new Error(`Relation ${row.id} is missing after derived field recalculation`);
  }

  await logAudit(db, {
    userId: params.actor.id,
    userDisplayName: params.actor.displayName ?? null,
    workspace: params.workspace,
    operation: 'create',
    entityType: 'relation',
    entityId: snapshotRow.id,
    entityName: `${snapshotRow.in_entity_name} → ${snapshotRow.out_entity_name}`,
    schemaId: snapshotRow.schema_id,
    changes: { new: flattenRelationAuditFields(snapshotRow) },
    metadata: { relation: relationAuditContext(snapshotRow), ...params.auditMetadata }
  });

  await db.catalog.createEntityVersion({
    id: randomUUID(),
    workspace: params.workspace,
    record_id: snapshotRow.id,
    version_number: snapshotRow.version,
    kind: 'autosave',
    commit_message: null,
    created_at: snapshotRow.updated_at,
    created_by: params.actor.id,
    state: relationToBaseState(snapshotRow),
    applied_case_revision_id: null
  });
  await db.catalog.pruneAutosaveVersions(
    params.workspace,
    snapshotRow.id,
    RELATION_AUTOSAVE_KEEP_COUNT
  );

  const relationValidation = validation.relationResults.find(
    result => result.relationId === snapshotRow.id
  );
  return { ...snapshotRow, ...(relationValidation ? { validation: relationValidation } : {}) };
};

export const deleteRelationWithAudit = async (
  db: DatabaseAdapter,
  params: DeleteRelationWithAuditParams
): Promise<RelationDbResult | null> => {
  assertCatalogMutationTransaction(db);
  if (!params.skipTypedRelationCardinalityValidation) {
    await assertTypedRelationCardinality(db, params.workspace, [
      {
        relationSchemaId: params.relation.schema_id,
        inEntityId: params.relation.in_entity_id,
        outEntityId: params.relation.out_entity_id,
        delta: -1
      }
    ]);
  }
  const deleted = await db.relation.deleteRelation(params.workspace, params.relation.id);
  if (deleted == null) return null;
  await db.relation.releaseRelationEndpointPairKey?.(params.workspace, params.relation.id);

  await db.catalog.createEntityVersion({
    id: randomUUID(),
    workspace: params.workspace,
    record_id: params.relation.id,
    version_number: params.versionNumber,
    kind: 'deleted',
    commit_message: null,
    created_at: new Date(),
    created_by: params.actor.id,
    state: relationToBaseState(params.relation),
    applied_case_revision_id: null
  });

  await logAudit(db, {
    userId: params.actor.id,
    userDisplayName: params.actor.displayName ?? null,
    workspace: params.workspace,
    operation: 'delete',
    entityType: 'relation',
    entityId: params.relation.id,
    entityName: `${params.relation.in_entity_name} → ${params.relation.out_entity_name}`,
    schemaId: params.relation.schema_id,
    changes: { old: flattenRelationAuditFields(params.relation) },
    metadata: { relation: relationAuditContext(params.relation), ...params.auditMetadata }
  });

  await recalculateEntityDerivedFields(db, params.workspace, [
    params.relation.in_entity_id,
    params.relation.out_entity_id
  ]);
  const validation = await validateEntityGraph(db, params.workspace, [
    params.relation.in_entity_id,
    params.relation.out_entity_id
  ]);
  assertEntityGraphValid(validation);

  return deleted;
};

/**
 * Raw update + audit-log + version-snapshot for a relation instance, with no permission checks —
 * mirrors `updateEntityWithAudit` (entityMutations.ts). Callers (`updateWorkspaceRelation`,
 * `relationSyncOperations.ts`) are responsible for authorization before invoking this.
 */
export const updateRelationWithAudit = async (
  db: DatabaseAdapter,
  params: UpdateRelationWithAuditParams
): Promise<RelationDbResult | null> => {
  assertCatalogMutationTransaction(db);
  const updateSchema =
    typeof db.relation.getRelationSchema === 'function'
      ? await db.relation.getRelationSchema(params.workspace, params.previous.schema_id)
      : null;
  const nextInput = updateSchema
    ? {
        ...params.next,
        data: materializeDerivedFields(
          updateSchema.fields,
          params.next.data,
          { objectType: 'relation', objectId: params.relationId },
          updateSchema.groups ?? [],
          undefined,
          undefined,
          undefined,
          await loadDerivedEnumValues(db, params.workspace)
        )
      }
    : params.next;
  const row =
    params.expectedVersion === undefined
      ? await db.relation.updateRelation(params.workspace, params.relationId, nextInput)
      : await db.relation.updateRelation(
          params.workspace,
          params.relationId,
          nextInput,
          params.expectedVersion
        );
  if (row == null) return null;

  const recalculated = await recalculateEntityDerivedFields(db, params.workspace, [
    params.previous.in_entity_id,
    params.previous.out_entity_id,
    row.in_entity_id,
    row.out_entity_id
  ]);
  const validation = await validateEntityGraph(db, params.workspace, [
    params.previous.in_entity_id,
    params.previous.out_entity_id,
    row.in_entity_id,
    row.out_entity_id
  ]);
  assertEntityGraphValid(validation);

  // Recalculation can materialize derived values without incrementing the relation version.
  const snapshotRow = recalculated ? await db.relation.getRelation(params.workspace, row.id) : row;
  if (snapshotRow == null) {
    throw new Error(`Relation ${row.id} is missing after derived field recalculation`);
  }

  const changes = computeChanges(
    flattenRelationAuditFields(params.previous),
    flattenRelationAuditFields(snapshotRow),
    { alwaysInclude: ['_inEntityId', '_outEntityId'] }
  );
  await logAudit(db, {
    userId: params.actor.id,
    userDisplayName: params.actor.displayName ?? null,
    workspace: params.workspace,
    operation: 'update',
    entityType: 'relation',
    entityId: params.relationId,
    entityName: `${snapshotRow.in_entity_name} → ${snapshotRow.out_entity_name}`,
    schemaId: snapshotRow.schema_id,
    changes,
    metadata: { relation: relationAuditContext(snapshotRow), ...params.auditMetadata }
  });

  await db.catalog.createEntityVersion({
    id: randomUUID(),
    workspace: params.workspace,
    record_id: snapshotRow.id,
    version_number: snapshotRow.version,
    kind: params.versionKind ?? 'autosave',
    commit_message: params.commitMessage ?? null,
    created_at: snapshotRow.updated_at,
    created_by: params.actor.id,
    state: relationToBaseState(snapshotRow),
    applied_case_revision_id: params.appliedCaseRevisionId ?? null
  });
  await db.catalog.pruneAutosaveVersions(
    params.workspace,
    snapshotRow.id,
    RELATION_AUTOSAVE_KEEP_COUNT
  );

  const relationValidation = validation.relationResults.find(
    result => result.relationId === snapshotRow.id
  );
  return { ...snapshotRow, ...(relationValidation ? { validation: relationValidation } : {}) };
};
