import { assertDirectSchemaEditsAllowed } from '../schemaDraft/schemaChangeMode';
import { randomUUID } from 'node:crypto';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';
import { logAudit, extractEntityFields, computeChanges } from '../audit/db/auditLogging';
import { requireSchemaRead, requireWorkspaceCapability } from '../auth/authorization';
import { runAuthorizedOperation } from '../operation';
import { httpAssert } from '../../utils/httpAssert';
import {
  getRelationApprovalPolicy,
  getRelationApprovalPoliciesBySchema,
  upsertRelationApprovalPolicy
} from '../governance/schemaGovernancePolicy';
import {
  buildCreateRelationSchemaInput,
  buildUpdateRelationSchemaInput,
  compileRelationSchemaWithSharedGroups,
  toApiRelationSchema,
  toApiRelationSchemaVersion,
  toFieldMigrationFields
} from './relationSchemaHelpers';
import { assertCategoryExists, buildCategoryLookup } from './categoryOperations';
import type { CategoryLookup } from './schemaHelpers';
import { encodeCaseSubkind } from '../governance/governanceCaseSubkind';
import {
  buildFieldChangeSummary,
  describeHardBlockedChange,
  planFieldMigrations
} from '../fieldMigration/fieldMigrationPlanning';
import type { PendingFieldChange } from '@arch-register/api-types/common';
import type {
  CreateRelationSchemaRequest,
  RelationSchema,
  RelationSchemaVersion,
  UpdateRelationSchemaRequest
} from '@arch-register/api-types/relationSchemaContract';
import { validateDerivedFieldGroupAccess } from '../derived/derivedFields';
import { recalculateEntityDerivedFields } from '../derived/derivedRecalculation';
import { ensureDerivedRecalculationScheduleExists } from '../derived/derivedRecalculationJob';
import { throwRelationConstraintError } from './relationConstraintErrors';
import { listDuplicateRelationEndpointPairs } from './relationHelpers';

const relationSchemaChangeSummary = (
  oldFields: Parameters<typeof buildFieldChangeSummary>[0],
  newFields: Parameters<typeof buildFieldChangeSummary>[1],
  oldUniqueEndpointPair: boolean | undefined,
  newUniqueEndpointPair: boolean | undefined,
  fieldMigrations?: Parameters<typeof buildFieldChangeSummary>[2]
) => {
  const summary = buildFieldChangeSummary(oldFields, newFields, fieldMigrations);
  const oldValue = oldUniqueEndpointPair ?? false;
  const newValue = newUniqueEndpointPair ?? false;
  return oldValue === newValue
    ? summary
    : {
        ...summary,
        constraints: {
          unique_endpoint_pair: { from: oldValue, to: newValue }
        }
      };
};

const dbErrorMessages = {
  unique: 'A relation schema with that name already exists in this workspace',
  foreign: 'Cannot delete relation schema: relation instances still reference it'
} as const;

export const listWorkspaceRelationSchemas = async (
  db: DatabaseAdapter,
  workspace: string,
  event: AuthenticatedEvent
): Promise<RelationSchema[]> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to retrieve relation schemas',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireSchemaRead(authCtx);
      const [schemas, enums, categories, policiesBySchema] = await Promise.all([
        db.relation.listRelationSchemas(ws),
        db.catalog.listEnums(ws),
        buildCategoryLookup(db, ws),
        getRelationApprovalPoliciesBySchema(db, ws)
      ]);
      const counts = await Promise.all(
        schemas.map(schema => db.relation.countRelationsForSchema(ws, schema.id))
      );
      return schemas.map((schema, i) =>
        toApiRelationSchema(schema, counts[i]!, enums, categories, policiesBySchema.get(schema.id))
      );
    }
  });
};

export const getWorkspaceRelationSchema = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  event: AuthenticatedEvent
): Promise<RelationSchema> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to retrieve relation schema',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireSchemaRead(authCtx);
      const [row, enums, categories] = await Promise.all([
        db.relation.getRelationSchema(ws, id),
        db.catalog.listEnums(ws),
        buildCategoryLookup(db, ws)
      ]);
      httpAssert.present(row, { status: 404, message: `Relation schema '${id}' not found` });
      const relationCount = await db.relation.countRelationsForSchema(ws, id);
      return toApiRelationSchema(
        row,
        relationCount,
        enums,
        categories,
        await getRelationApprovalPolicy(db, ws, id)
      );
    }
  });
};

type RelationSchemaApplyContext = {
  userId: string;
  /** Set when applied as part of a schema draft publication. */
  publicationId?: string | null;
  /** Publish runs derived recalculation and post-commit scheduling once for the whole publication. */
  skipRecalc?: boolean;
  /** Id for a created relation schema; defaults to a generated one. */
  id?: string;
};

/**
 * Authorization-free relation schema writes, shared by the direct operations and schema draft
 * publish (which passes its transaction handle as `db`).
 */
export const applyCreateRelationSchema = async (
  db: DatabaseAdapter,
  ws: string,
  body: CreateRelationSchemaRequest,
  ctx: RelationSchemaApplyContext
) => {
  const timestamp = new Date();
  const [entitySchemas, sharedGroups] = await Promise.all([
    db.catalog.listSchemas(ws),
    db.catalog.listSharedFieldGroups(ws)
  ]);
  const knownEntitySchemaIds = new Set(entitySchemas.map(schema => schema.id));
  const requested = {
    ...buildCreateRelationSchemaInput(ws, body, knownEntitySchemaIds, timestamp),
    ...(ctx.id ? { id: ctx.id } : {})
  };
  const { relation_approval_policy, ...schemaInput } = requested;
  const categoryName = await assertCategoryExists(db, ws, schemaInput.category_id);
  const compiled = compileRelationSchemaWithSharedGroups(schemaInput, sharedGroups);
  validateDerivedFieldGroupAccess(compiled.fields, compiled.groups ?? [], 'relation');
  const row = await db.relation.createRelationSchema(compiled);
  await upsertRelationApprovalPolicy(
    db,
    ws,
    row.id,
    relation_approval_policy,
    timestamp,
    ctx.userId
  );

  await db.relation.createRelationSchemaVersion({
    id: randomUUID(),
    workspace: ws,
    schema_id: row.id,
    version: row.version ?? 1,
    name: row.name,
    category: categoryName,
    description: row.description,
    in_schema_ids: row.in_schema_ids,
    out_schema_ids: row.out_schema_ids,
    in_label: row.in_label,
    out_label: row.out_label,
    fields: row.fields,
    groups: row.groups ?? [],
    validation_rules: row.validation_rules ?? [],
    color: row.color,
    icon: row.icon,
    unique_endpoint_pair: row.unique_endpoint_pair ?? false,
    change_summary: {
      ...buildFieldChangeSummary(null, toFieldMigrationFields(row.fields)),
      ...(row.unique_endpoint_pair
        ? { constraints: { unique_endpoint_pair: { from: false, to: true } } }
        : {})
    },
    publication_id: ctx.publicationId ?? null,
    created_by: ctx.userId,
    created_at: timestamp
  });

  await logAudit(db, {
    userId: ctx.userId,
    workspace: ws,
    operation: 'create',
    entityType: 'relation_schema',
    entityId: row.id,
    entityName: row.name,
    changes: { new: extractEntityFields(row) }
  });

  if (!ctx.skipRecalc) await ensureDerivedRecalculationScheduleExists(db, ws, new Date());
  return { row, categoryName, relation_approval_policy };
};

export const applyUpdateRelationSchema = async (
  db: DatabaseAdapter,
  ws: string,
  id: string,
  body: UpdateRelationSchemaRequest,
  ctx: RelationSchemaApplyContext
) => {
  const oldRow = await db.relation.getRelationSchema(ws, id);
  httpAssert.present(oldRow, { status: 404, message: `Relation schema '${id}' not found` });

  const [entitySchemas, sharedGroups] = await Promise.all([
    db.catalog.listSchemas(ws),
    db.catalog.listSharedFieldGroups(ws)
  ]);
  const knownEntitySchemaIds = new Set(entitySchemas.map(schema => schema.id));
  const next = buildUpdateRelationSchemaInput(body, oldRow, knownEntitySchemaIds, new Date());
  const categoryName = await assertCategoryExists(db, ws, next.category_id);
  const compiledNext = compileRelationSchemaWithSharedGroups(
    { ...oldRow, ...next, shared_field_group_links: next.shared_field_group_links },
    sharedGroups
  );
  const fieldMigrations = body.fieldMigrations;

  const relationCount = await db.relation.countRelationsForSchema(ws, id);

  const finalFields = [...compiledNext.fields];
  const fieldMigrationPlan = planFieldMigrations(
    toFieldMigrationFields(oldRow.fields),
    toFieldMigrationFields(compiledNext.fields),
    fieldMigrations,
    {
      decisionRequiredFieldIds: relationCount > 0 ? undefined : new Set<string>(),
      applicableFieldIds: relationCount > 0 ? undefined : new Set<string>()
    }
  );
  const dataMigrations = relationCount > 0 ? fieldMigrationPlan.dataMigrations : [];

  if (relationCount > 0) {
    httpAssert.true(fieldMigrationPlan.hardBlocked.length === 0, {
      status: 409,
      message: `Cannot update relation schema: ${fieldMigrationPlan.hardBlocked
        .map(change => describeHardBlockedChange(change))
        .join('; ')}`
    });

    const unresolved = fieldMigrationPlan.unresolved;
    if (unresolved.length > 0) {
      const pendingChanges: PendingFieldChange[] = unresolved.map(change => ({
        fieldId: change.fieldId,
        fieldName: change.fieldName,
        kind: change.kind,
        renamedToId: change.renamedToId,
        entityCount: 0
      }));
      httpAssert.true(false, {
        status: 409,
        message: `Cannot update relation schema: field changes require a migration decision (${pendingChanges.map(c => c.fieldName).join(', ')})`,
        data: { code: 'SCHEMA_MIGRATION_REQUIRED', pendingChanges }
      });
    }

    const oldFieldsById = new Map(oldRow.fields.map(field => [field.id, field]));
    for (const fieldId of fieldMigrationPlan.archiveFieldIds) {
      const oldField = oldFieldsById.get(fieldId);
      if (oldField && !finalFields.some(field => field.id === oldField.id)) {
        finalFields.push({ ...oldField, archived: true });
      }
    }
  }

  validateDerivedFieldGroupAccess(finalFields, compiledNext.groups ?? [], 'relation');

  const row = await db.core.transaction(async tx => {
    await tx.relation.lockRelationSchemaForConstraintMutation?.(ws, id);
    for (const migration of dataMigrations) {
      if (migration.action === 'rename') {
        await tx.relation.renameRelationDataField(
          ws,
          id,
          migration.oldFieldId,
          migration.newFieldId
        );
      } else {
        await tx.relation.removeRelationDataField(ws, id, migration.oldFieldId);
        await tx.governanceCaseConfig.deleteCaseConfigForSubkindOrDescendants(
          ws,
          encodeCaseSubkind(id, migration.oldFieldId)
        );
      }
    }

    const updated = await tx.relation.updateRelationSchema(ws, id, {
      name: next.name,
      category_id: next.category_id,
      description: next.description,
      in_schema_ids: next.in_schema_ids,
      out_schema_ids: next.out_schema_ids,
      fields: finalFields,
      groups: compiledNext.groups,
      validation_rules: compiledNext.validation_rules ?? [],
      shared_field_group_links: compiledNext.shared_field_group_links ?? [],
      color: next.color,
      icon: next.icon,
      unique_endpoint_pair: next.unique_endpoint_pair,
      version: (oldRow.version ?? 1) + 1,
      updated_at: next.updated_at
    });
    httpAssert.present(updated, { status: 404, message: `Relation schema '${id}' not found` });
    if (next.relation_approval_policy !== undefined) {
      await upsertRelationApprovalPolicy(
        tx,
        ws,
        id,
        next.relation_approval_policy,
        next.updated_at,
        ctx.userId
      );
    }

    if (updated.unique_endpoint_pair) {
      const duplicates = await listDuplicateRelationEndpointPairs(tx, ws, id);
      if (duplicates.length > 0) {
        throwRelationConstraintError(
          duplicates.map(pair => ({
            kind: 'endpoint_pair_unique' as const,
            relation_schema_id: id,
            in_entity_id: pair.in_entity_id,
            out_entity_id: pair.out_entity_id,
            existing_count: pair.relation_count,
            projected_count: pair.relation_count
          }))
        );
      }
    }
    await tx.relation.setRelationEndpointPairKeys?.(ws, id, updated.unique_endpoint_pair === true);

    await tx.relation.createRelationSchemaVersion({
      id: randomUUID(),
      workspace: ws,
      schema_id: id,
      version: updated.version ?? 1,
      name: updated.name,
      category: categoryName,
      description: updated.description,
      in_schema_ids: updated.in_schema_ids,
      out_schema_ids: updated.out_schema_ids,
      in_label: updated.in_label,
      out_label: updated.out_label,
      fields: updated.fields,
      groups: updated.groups ?? [],
      validation_rules: updated.validation_rules ?? [],
      color: updated.color,
      icon: updated.icon,
      unique_endpoint_pair: updated.unique_endpoint_pair ?? false,
      change_summary: relationSchemaChangeSummary(
        toFieldMigrationFields(oldRow.fields),
        toFieldMigrationFields(finalFields),
        oldRow.unique_endpoint_pair,
        updated.unique_endpoint_pair,
        fieldMigrations
      ),
      publication_id: ctx.publicationId ?? null,
      created_by: ctx.userId,
      created_at: next.updated_at
    });

    return updated;
  });

  // A derived-field or its dependency may have been added/changed/removed — re-materialize
  // relation derived values across the workspace, mirroring the entity schema update path.
  const derivedFieldsTouched =
    oldRow.fields.some(field => field.type === 'derived') ||
    row.fields.some(field => field.type === 'derived');
  if (!ctx.skipRecalc && relationCount > 0 && derivedFieldsTouched) {
    await recalculateEntityDerivedFields(db, ws);
  }
  if (!ctx.skipRecalc) await ensureDerivedRecalculationScheduleExists(db, ws, next.updated_at);

  const changes = computeChanges(extractEntityFields(oldRow), extractEntityFields(row));

  await logAudit(db, {
    userId: ctx.userId,
    workspace: ws,
    operation: 'update',
    entityType: 'relation_schema',
    entityId: id,
    entityName: row.name,
    changes,
    metadata: fieldMigrations ? { fieldMigrations } : undefined
  });
  return { row, categoryName, relationCount };
};

export const applyDeleteRelationSchema = async (
  db: DatabaseAdapter,
  ws: string,
  id: string,
  ctx: RelationSchemaApplyContext
) => {
  const schema = await db.relation.getRelationSchema(ws, id);
  httpAssert.present(schema, { status: 404, message: `Relation schema '${id}' not found` });

  const relationCount = await db.relation.countRelationsForSchema(ws, id);
  httpAssert.true(relationCount === 0, {
    status: 409,
    message: 'Cannot delete relation schema: relation instances still reference it'
  });

  await db.relation.deleteRelationSchema(ws, id);
  await db.governanceCaseConfig.deleteCaseConfigForSubkindOrDescendants(ws, id);

  await logAudit(db, {
    userId: ctx.userId,
    workspace: ws,
    operation: 'delete',
    entityType: 'relation_schema',
    entityId: id,
    entityName: schema.name,
    changes: { old: extractEntityFields(schema) }
  });
};

export const createWorkspaceRelationSchema = async (
  db: DatabaseAdapter,
  workspace: string,
  body: CreateRelationSchemaRequest,
  event: AuthenticatedEvent
): Promise<RelationSchema> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to create relation schema',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'schema.edit');
      await assertDirectSchemaEditsAllowed(db, ws);
      const { row, categoryName, relation_approval_policy } = await applyCreateRelationSchema(
        db,
        ws,
        body,
        { userId: authCtx.userId }
      );

      const enums = await db.catalog.listEnums(ws);
      const categories: CategoryLookup =
        row.category_id && categoryName ? new Map([[row.category_id, categoryName]]) : new Map();
      return toApiRelationSchema(row, 0, enums, categories, relation_approval_policy);
    }
  });
};

export const updateWorkspaceRelationSchema = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  body: UpdateRelationSchemaRequest,
  event: AuthenticatedEvent
): Promise<RelationSchema> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to update relation schema',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'schema.edit');
      await assertDirectSchemaEditsAllowed(db, ws);
      const { row, categoryName, relationCount } = await applyUpdateRelationSchema(
        db,
        ws,
        id,
        body,
        {
          userId: authCtx.userId
        }
      );

      const enums = await db.catalog.listEnums(ws);
      const categories: CategoryLookup =
        row.category_id && categoryName ? new Map([[row.category_id, categoryName]]) : new Map();
      return toApiRelationSchema(
        row,
        relationCount,
        enums,
        categories,
        await getRelationApprovalPolicy(db, ws, id)
      );
    }
  });
};

export const listWorkspaceRelationSchemaVersions = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  event: AuthenticatedEvent
): Promise<RelationSchemaVersion[]> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to retrieve relation schema version history',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireSchemaRead(authCtx);
      const schema = await db.relation.getRelationSchema(ws, id);
      httpAssert.present(schema, { status: 404, message: `Relation schema '${id}' not found` });
      const [versions, enums] = await Promise.all([
        db.relation.listRelationSchemaVersions(ws, id),
        db.catalog.listEnums(ws)
      ]);
      return versions.map(version => toApiRelationSchemaVersion(version, enums));
    }
  });
};

export const deleteWorkspaceRelationSchema = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  event: AuthenticatedEvent
): Promise<{ success: boolean; message: string }> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to delete relation schema',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'schema.edit');
      await assertDirectSchemaEditsAllowed(db, ws);
      await applyDeleteRelationSchema(db, ws, id, { userId: authCtx.userId });

      return { success: true, message: `Relation schema '${id}' deleted` };
    }
  });
};
