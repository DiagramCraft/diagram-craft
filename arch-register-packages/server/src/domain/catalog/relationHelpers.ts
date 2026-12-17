import type { RelationDbResult } from './db/relationDatabase';
import type { RelationSchemaDbResult, RelationSchemaVersionDbResult } from './db/relationDatabase';
import type { Entity, SchemaDbResult } from './db/catalogDatabase';
import type { RelationRecord } from '@arch-register/api-types/relationContract';
import {
  isEntityRelationField,
  type EntityRelationField
} from '@arch-register/api-types/relationSchemaContract';
import {
  isTypedRelationField,
  type TypedRelationField
} from '@arch-register/api-types/schemaContract';
import type { RelationConstraintViolation } from '@arch-register/api-types/relationSchemaContract';
import { PermissionChecker, type WorkspaceAuthorizationContext } from '@arch-register/permissions';
import type { DatabaseAdapter } from '../../db/database';
import { httpAssert } from '../../utils/httpAssert';
import { filterRestrictedFieldGroups } from '../auth/fieldGroupAccessControl';
import { filterExternalMetadata } from '../externalMetadata/externalMetadataHelpers';
import { getRelationApprovalPolicy } from '../governance/schemaGovernancePolicy';
import { requireTypedRelationEdit } from './relationAccessControl';
import { throwRelationConstraintError } from './relationConstraintErrors';

const checker = new PermissionChecker();

/**
 * Resolves a relation's endpoint entities' schemas, needed by requireTypedRelationEdit's
 * OR-across-endpoints permission model. Shared by every surface that needs to authorize editing
 * an *existing* relation instance without already having its owner schemas to hand (relationOperations.ts
 * has its own copy fetched inline where it already has other schema lookups in flight; this one is
 * for callers in the change-case and relation-change workflow modules that don't).
 *
 * A temporal caller can provide the endpoint schema catalog that was resolved for its
 * point-in-time read. When omitted, the live catalog is used as before.
 */
export const getRelationOwnerSchemas = async (
  db: DatabaseAdapter,
  workspace: string,
  relation: { in_entity_id: string; out_entity_id: string },
  schemaCatalog?: ReadonlyMap<string, SchemaDbResult | null>
) => {
  const [inEntity, outEntity] = await Promise.all([
    db.catalog.getEntity(workspace, relation.in_entity_id),
    db.catalog.getEntity(workspace, relation.out_entity_id)
  ]);
  const schemaById =
    schemaCatalog ??
    new Map((await db.catalog.listSchemas(workspace)).map(schema => [schema.id, schema]));
  return {
    inSchema: inEntity ? schemaById.get(inEntity.schema_id) : undefined,
    outSchema: outEntity ? schemaById.get(outEntity.schema_id) : undefined
  };
};

/**
 * Relation endpoints are immutable outside a proposal too (see the endpoint-immutability
 * regression tests in relationOperations.test.ts) — delete-and-recreate is the only supported way
 * to re-point a relation. Both change-case surfaces (the single-relation approval workflow in
 * relationChangeOperations.ts and the multi-record planned-change workflow in
 * changeCaseOperations.ts) build their proposed state from an arbitrary caller-supplied
 * `proposedState` object, so both workflow surfaces need this same guard — otherwise an endpoint
 * change is either silently dropped or silently applied depending on which surface reads it.
 */
export const assertRelationProposalEndpointsUnchanged = (
  relation: { in_entity_id: string; out_entity_id: string },
  proposedState: Record<string, unknown>
) => {
  const proposedInEntityId = String(proposedState['in_entity_id'] ?? relation.in_entity_id);
  const proposedOutEntityId = String(proposedState['out_entity_id'] ?? relation.out_entity_id);
  httpAssert.true(
    proposedInEntityId === relation.in_entity_id && proposedOutEntityId === relation.out_entity_id,
    {
      status: 400,
      message: 'Changing a relation endpoint is not supported by a relation change proposal'
    }
  );
};

export const requireRelationCaseMemberEditAccess = async (
  db: DatabaseAdapter,
  workspace: string,
  authCtx: WorkspaceAuthorizationContext,
  relation: RelationDbResult
) => {
  const { inSchema, outSchema } = await getRelationOwnerSchemas(db, workspace, relation);
  requireTypedRelationEdit(
    authCtx,
    [
      { schema: inSchema, direction: 'in' },
      { schema: outSchema, direction: 'out' }
    ],
    relation.schema_id,
    relation.owner
  );
};

/**
 * Resolves the relation schema (and, for a given version's created_at, the relation_schema_version
 * that was live at that time) so version redaction can apply the field-group ACL that actually
 * applied when the version was recorded — mirroring entityVersionOrpc.ts's
 * createVersionSchemaResolver, simplified because a relation's schema_id never changes after
 * creation (RelationDbUpdate has no schema_id field), unlike an entity's.
 */
export const createRelationVersionSchemaResolver = (db: DatabaseAdapter, workspace: string) => {
  const lookups = new Map<
    string,
    Promise<{
      schema: RelationSchemaDbResult | null;
      schemaVersions: RelationSchemaVersionDbResult[];
    }>
  >();

  const getSchemaLookup = (schemaId: string) => {
    const existing = lookups.get(schemaId);
    if (existing) return existing;
    const lookup = Promise.all([
      db.relation.getRelationSchema(workspace, schemaId),
      db.relation.listRelationSchemaVersions(workspace, schemaId)
    ]).then(([schema, schemaVersions]) => ({ schema, schemaVersions }));
    lookups.set(schemaId, lookup);
    return lookup;
  };

  return async (
    version: { state: Record<string, unknown>; created_at: Date },
    fallbackSchemaId?: string
  ) => {
    const schemaId = String(version.state['schema_id'] ?? fallbackSchemaId ?? '');
    const { schema, schemaVersions } = schemaId
      ? await getSchemaLookup(schemaId)
      : { schema: null, schemaVersions: [] as RelationSchemaVersionDbResult[] };

    const historicalSchema =
      [...schemaVersions]
        .filter(schemaVersion => schemaVersion.created_at <= version.created_at)
        .sort((left, right) => right.created_at.getTime() - left.created_at.getTime())[0] ?? null;

    return { schema, historicalSchema };
  };
};

/** Reserved (underscore-prefixed) keys are metadata; everything else is relation field data. */
export const extractRelationFieldData = (body: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(body).filter(([key]) => !key.startsWith('_')));

/** Normalizes a relation's `_owner`/`_lifecycle` mutation input (id string or `{ id }` object) to
 *  a plain id, mirroring dataHelpers.ts's extractId for the analogous entity mutation fields. */
export const extractRelationOwnerOrLifecycleId = (value: unknown): string | null => {
  if (typeof value === 'string') return value.trim() === '' ? null : value;
  if (
    value != null &&
    typeof value === 'object' &&
    'id' in value &&
    typeof (value as Record<string, unknown>)['id'] === 'string'
  ) {
    return (value as Record<string, unknown>)['id'] as string;
  }
  return null;
};

/**
 * Validates that both endpoint entities exist in the workspace and match the relation schema's
 * `in`/`out` endpoint-set constraints, mirroring `normalizeEntityRelationFields` (dataHelpers.ts)
 * for generic reference/containment fields.
 */
export const validateRelationEndpoints = (
  schema: RelationSchemaDbResult,
  inEntity: { id: string; schema_id: string } | null,
  outEntity: { id: string; schema_id: string } | null
) => {
  httpAssert.present(inEntity, { status: 400, message: `"in" endpoint entity not found` });
  httpAssert.present(outEntity, { status: 400, message: `"out" endpoint entity not found` });
  httpAssert.true(
    schema.in_schema_ids === 'any' || schema.in_schema_ids.includes(inEntity.schema_id),
    {
      status: 400,
      message: `"in" endpoint entity's schema is not allowed by relation schema '${schema.name}' (allowed: ${schema.in_schema_ids === 'any' ? 'any' : schema.in_schema_ids.join(', ')})`
    }
  );
  httpAssert.true(
    schema.out_schema_ids === 'any' || schema.out_schema_ids.includes(outEntity.schema_id),
    {
      status: 400,
      message: `"out" endpoint entity's schema is not allowed by relation schema '${schema.name}' (allowed: ${schema.out_schema_ids === 'any' ? 'any' : schema.out_schema_ids.join(', ')})`
    }
  );
  httpAssert.true(inEntity.id !== outEntity.id, {
    status: 400,
    message: 'A relation cannot connect an entity to itself'
  });
};

export type TypedRelationCardinalityChange = {
  relationSchemaId: string;
  inEntityId: string;
  outEntityId: string;
  delta: number;
  relationId?: string;
};

type TypedRelationCardinalityEndpoint = {
  entityId: string;
  relationSchemaId: string;
  direction: TypedRelationField['direction'];
  delta: number;
};

/**
 * Checks the projected cardinality for every typedRelation binding affected by a relation
 * mutation. The relation database names its endpoint-oriented collections from the relation's
 * perspective: an entity occupying the `in` endpoint appears in `outgoing`, and an entity
 * occupying the `out` endpoint appears in `incoming`.
 *
 * This helper deliberately checks all matching fields. A schema may expose the same relation
 * schema/direction more than once, and each binding is an independent constraint.
 */
export const assertTypedRelationCardinality = async (
  db: DatabaseAdapter,
  workspace: string,
  changes: readonly TypedRelationCardinalityChange[]
) => {
  if (changes.length === 0) return;

  // A few lightweight test adapters intentionally omit catalog/relation lookup methods. The
  // production DatabaseAdapter always supplies them; retaining this guard keeps the helper
  // compatible with those adapters while still making the live path authoritative.
  if (
    typeof db.catalog.getSchema !== 'function' ||
    typeof db.relation.listRelationsForEntity !== 'function'
  ) {
    return;
  }

  const relationSchemaIds = [...new Set(changes.map(change => change.relationSchemaId))].sort();
  for (const relationSchemaId of relationSchemaIds) {
    await db.relation.lockRelationSchemaForConstraintMutation?.(workspace, relationSchemaId);
  }
  await db.relation.lockEntitiesForConstraintMutation?.(
    workspace,
    [...new Set(changes.flatMap(change => [change.inEntityId, change.outEntityId]))].sort()
  );

  const endpoints = new Map<string, TypedRelationCardinalityEndpoint>();
  const addEndpoint = (
    entityId: string,
    relationSchemaId: string,
    direction: TypedRelationField['direction'],
    delta: number
  ) => {
    const key = `${entityId}\u0000${relationSchemaId}\u0000${direction}`;
    const existing = endpoints.get(key);
    if (existing) {
      existing.delta += delta;
      return;
    }
    endpoints.set(key, { entityId, relationSchemaId, direction, delta });
  };

  for (const change of changes) {
    addEndpoint(change.inEntityId, change.relationSchemaId, 'in', change.delta);
    addEndpoint(change.outEntityId, change.relationSchemaId, 'out', change.delta);
  }

  const violations: RelationConstraintViolation[] = [];
  await Promise.all(
    [...endpoints.values()].map(async endpoint => {
      const entity = await db.catalog.getEntity(workspace, endpoint.entityId);
      httpAssert.present(entity, {
        status: 400,
        message: `Entity '${endpoint.entityId}' not found`
      });
      const schema = await db.catalog.getSchema(workspace, entity.schema_id);
      httpAssert.present(schema, {
        status: 400,
        message: `Schema '${entity.schema_id}' not found`
      });

      const fields = schema.fields.filter(
        (field): field is TypedRelationField =>
          isTypedRelationField(field) &&
          field.relationSchemaId === endpoint.relationSchemaId &&
          field.direction === endpoint.direction
      );
      if (fields.length === 0) return;

      const relations = await db.relation.listRelationsForEntity(workspace, endpoint.entityId);
      const currentRelations =
        endpoint.direction === 'in' ? relations.outgoing : relations.incoming;
      const currentCount = currentRelations.filter(
        relation => relation.schema_id === endpoint.relationSchemaId
      ).length;
      const projectedCount = currentCount + endpoint.delta;

      for (const field of fields) {
        // A minimum is enforced when a mutation removes relations; creations are allowed to
        // move an entity toward a newly introduced minimum. Likewise, a maximum is enforced on
        // additions, while deletions are allowed to repair an existing over-limit state.
        if (endpoint.delta < 0) {
          if (projectedCount < field.minCount) {
            violations.push({
              kind: 'typed_relation_minimum',
              relation_schema_id: endpoint.relationSchemaId,
              field_id: field.id,
              field_name: field.name,
              direction: endpoint.direction,
              entity_id: endpoint.entityId,
              projected_count: projectedCount,
              limit: field.minCount
            });
          }
        }
        if (endpoint.delta > 0) {
          if (field.maxCount !== -1 && projectedCount > field.maxCount) {
            violations.push({
              kind: 'typed_relation_maximum',
              relation_schema_id: endpoint.relationSchemaId,
              field_id: field.id,
              field_name: field.name,
              direction: endpoint.direction,
              entity_id: endpoint.entityId,
              projected_count: projectedCount,
              limit: field.maxCount
            });
          }
        }
      }
    })
  );
  if (violations.length > 0) throwRelationConstraintError(violations);
};

/**
 * Checks the ordered endpoint pair for relation schemas that opt into pair uniqueness. The
 * database key is still the final authority for concurrent writes; this preflight supplies the
 * same useful diagnostic for normal requests and import batches.
 */
export const assertRelationEndpointPairUniqueness = async (
  db: DatabaseAdapter,
  workspace: string,
  changes: readonly TypedRelationCardinalityChange[]
) => {
  if (changes.length === 0 || typeof db.relation.listRelations !== 'function') return;

  const pairs = new Map<
    string,
    {
      relationSchemaId: string;
      inEntityId: string;
      outEntityId: string;
      additions: TypedRelationCardinalityChange[];
      removals: Set<string>;
    }
  >();
  for (const change of changes) {
    const key = `${change.relationSchemaId}\u0000${change.inEntityId}\u0000${change.outEntityId}`;
    const pair = pairs.get(key) ?? {
      relationSchemaId: change.relationSchemaId,
      inEntityId: change.inEntityId,
      outEntityId: change.outEntityId,
      additions: [],
      removals: new Set<string>()
    };
    if (change.delta > 0) pair.additions.push(change);
    if (change.delta < 0 && change.relationId) pair.removals.add(change.relationId);
    pairs.set(key, pair);
  }

  const violations: RelationConstraintViolation[] = [];
  for (const pair of pairs.values()) {
    if (pair.additions.length === 0) continue;
    const schema = await db.relation.getRelationSchema(workspace, pair.relationSchemaId);
    if (!schema?.unique_endpoint_pair) continue;

    const existing = (
      await db.relation.listRelations(
        workspace,
        {
          schemaId: pair.relationSchemaId,
          inEntityId: pair.inEntityId,
          outEntityId: pair.outEntityId
        },
        { limit: 100, offset: 0 }
      )
    ).items;
    const existingIds = new Set(
      existing.filter(relation => !pair.removals.has(relation.id)).map(relation => relation.id)
    );
    const projectedCount = existingIds.size + pair.additions.length;
    if (projectedCount > 1) {
      violations.push({
        kind: 'endpoint_pair_unique',
        relation_schema_id: pair.relationSchemaId,
        in_entity_id: pair.inEntityId,
        out_entity_id: pair.outEntityId,
        existing_count: existingIds.size,
        projected_count: projectedCount
      });
    }
  }
  if (violations.length > 0) throwRelationConstraintError(violations);
};

/** Lists all active duplicate ordered endpoint pairs for constraint activation/previews. */
export const listDuplicateRelationEndpointPairs = async (
  db: DatabaseAdapter,
  workspace: string,
  schemaId: string
) => {
  if (db.relation.listDuplicateRelationEndpointPairs) {
    return db.relation.listDuplicateRelationEndpointPairs(workspace, schemaId);
  }

  const counts = new Map<
    string,
    { in_entity_id: string; out_entity_id: string; relation_count: number }
  >();
  const pageSize = 1000;
  let offset = 0;
  while (true) {
    const page = await db.relation.listRelations(
      workspace,
      { schemaId },
      { limit: pageSize, offset }
    );
    for (const relation of page.items) {
      const key = `${relation.in_entity_id}\u0000${relation.out_entity_id}`;
      const current = counts.get(key);
      if (current) current.relation_count++;
      else {
        counts.set(key, {
          in_entity_id: relation.in_entity_id,
          out_entity_id: relation.out_entity_id,
          relation_count: 1
        });
      }
    }
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) break;
  }
  return [...counts.values()].filter(pair => pair.relation_count > 1);
};

export const entityRelationFields = (schema: RelationSchemaDbResult) =>
  schema.fields.filter(isEntityRelationField);

const normalizeEntityRelationIds = (value: unknown, field: EntityRelationField): string[] => {
  httpAssert.true(Array.isArray(value), {
    message: `${field.name} must be provided as an array of entity ids`
  });

  const rawValues = Array.isArray(value) ? value : [];
  const ids = rawValues
    .map((item: unknown) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);

  httpAssert.true(ids.length === rawValues.length, {
    message: `${field.name} must contain only non-empty string ids`
  });

  return ids;
};

/**
 * Validates and normalizes a relation instance's `entityRelation` field values, mirroring
 * `normalizeEntityRelationFields` (dataHelpers.ts) for entity reference/containment fields: each
 * value must be an array of target entity ids, respecting minCount/maxCount, and every target
 * must exist, be in the same workspace, and match the field's declared schemaId.
 *
 * `data` should be the relation instance's full, final field-value set (not a partial patch) —
 * callers merge a partial update onto the existing row before calling this, so minCount is
 * enforced against the resulting state rather than only the fields present in a given request.
 */
export const normalizeRelationEntityFields = ({
  schema,
  workspace,
  data,
  entities
}: {
  schema: RelationSchemaDbResult;
  workspace: string;
  data: Record<string, unknown>;
  entities: Entity[];
}): Record<string, unknown> => {
  const entityLookup = new Map(entities.map(entity => [entity.id, entity]));
  const normalized = { ...data };

  for (const field of entityRelationFields(schema)) {
    const rawValue = normalized[field.id];
    const ids =
      rawValue == null || rawValue === '' ? [] : normalizeEntityRelationIds(rawValue, field);

    httpAssert.true(ids.length >= field.minCount, {
      message: `${field.name} requires at least ${field.minCount} entity reference(s)`
    });
    httpAssert.true(field.maxCount === -1 || ids.length <= field.maxCount, {
      message: `${field.name} allows at most ${field.maxCount} entity reference(s)`
    });

    for (const id of ids) {
      const target = entityLookup.get(id);
      httpAssert.present(target, {
        status: 400,
        message: `${field.name} references unknown entity '${id}'`
      });
      httpAssert.true(target.workspace === workspace, {
        message: `${field.name} references an entity in a different workspace`
      });
      httpAssert.true(target.schema_id === field.schemaId, {
        message: `${field.name} must reference entities of schema '${field.schemaId}'`
      });
    }

    normalized[field.id] = ids;
  }

  return normalized;
};

/**
 * Mirrors `entityRequiresApproval` (entityChangeOperations.ts): an instance-level override always
 * wins; absent an override, the schema's policy decides (a `relation.change-case` workflow config
 * row scoped to the relation schema, see schemaGovernancePolicy.ts).
 */
export const relationRequiresApprovalWithPolicy = (
  policy: 'required' | 'disabled' | undefined,
  relation: { approval_policy_override: 'required' | 'disabled' | null }
) =>
  relation.approval_policy_override === 'required' ||
  (relation.approval_policy_override !== 'disabled' && policy === 'required');

export const relationRequiresApproval = async (
  db: DatabaseAdapter,
  workspace: string,
  schema: { id: string },
  relation: { approval_policy_override: 'required' | 'disabled' | null }
) =>
  relationRequiresApprovalWithPolicy(
    await getRelationApprovalPolicy(db, workspace, schema.id),
    relation
  );

/**
 * Gates direct edits to an *existing* relation instance the same way `entityRequiresApproval`
 * gates entity update/restore (entityMutationOperations.ts, entityVersionOrpc.ts) — create and
 * delete are deliberately never gated here either, matching entity semantics: creating something
 * new has no prior approved state to protect, and deleting doesn't either. This blocks direct
 * edits; changes go through the relation change-case flow (relationChangeOperations.ts).
 */
export const assertRelationMutationsSupported = async (
  db: DatabaseAdapter,
  workspace: string,
  schema: { id: string },
  relation: { approval_policy_override: 'required' | 'disabled' | null }
) => {
  httpAssert.true(!(await relationRequiresApproval(db, workspace, schema, relation)), {
    status: 409,
    statusText: 'Conflict',
    message: 'This relation instance requires an approved change proposal before it can be edited'
  });
};

/**
 * Snapshot of relation instance state written to record_version on create/update, mirroring
 * `entityToBaseState` (entityMutations.ts). Endpoint ids are part of a relation's identity (there
 * is no slug/namespace/name to snapshot instead).
 */
export const relationToBaseState = (row: RelationDbResult): Record<string, unknown> => ({
  id: row.id,
  workspace: row.workspace,
  schema_id: row.schema_id,
  in_entity_id: row.in_entity_id,
  out_entity_id: row.out_entity_id,
  data: row.data,
  owner: row.owner,
  lifecycle: row.lifecycle,
  version: row.version,
  approval_policy_override: row.approval_policy_override,
  created_at: row.created_at,
  updated_at: row.updated_at
});

/** Returns the only mutable part of a relation proposal, if it is a field-value object. */
export const getRelationProposalData = (
  state: Record<string, unknown> | null
): Record<string, unknown> | undefined => {
  const data = state?.['data'];
  return data != null && typeof data === 'object' && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : undefined;
};

/** Flattens relation field data to top level for audit logging, mirroring `flattenEntityAuditFields`. */
export const flattenRelationAuditFields = (row: RelationDbResult): Record<string, unknown> => ({
  _schemaId: row.schema_id,
  _inEntityId: row.in_entity_id,
  _outEntityId: row.out_entity_id,
  _owner: row.owner,
  _lifecycle: row.lifecycle,
  ...row.data
});

/** Stable relation identity used by asynchronous audit consumers, including deleted relations. */
export type RelationAuditContext = {
  id: string;
  schema: { id: string; name: string };
  in: { id: string; name: string };
  out: { id: string; name: string };
};

export const relationAuditContext = (row: RelationDbResult): RelationAuditContext => ({
  id: row.id,
  schema: { id: row.schema_id, name: row.schema_name },
  in: { id: row.in_entity_id, name: row.in_entity_name },
  out: { id: row.out_entity_id, name: row.out_entity_name }
});

export const toApiRelation = (
  row: RelationDbResult,
  authCtx: WorkspaceAuthorizationContext | null = null,
  schema: RelationSchemaDbResult | null | undefined = null
): RelationRecord => ({
  _uid: row.id,
  _schema: { id: row.schema_id, name: row.schema_name },
  _in: {
    id: row.in_entity_id,
    name: row.in_entity_name,
    ...(row.in_entity_schema_id ? { schemaId: row.in_entity_schema_id } : {})
  },
  _out: {
    id: row.out_entity_id,
    name: row.out_entity_name,
    ...(row.out_entity_schema_id ? { schemaId: row.out_entity_schema_id } : {})
  },
  _owner: row.owner ? { id: row.owner, name: row.owner_name ?? row.owner } : null,
  _lifecycle: row.lifecycle
    ? { id: row.lifecycle, name: row.lifecycle_label ?? row.lifecycle }
    : null,
  _version: row.version,
  _createdAt: row.created_at.toISOString(),
  _updatedAt: row.updated_at.toISOString(),
  _externalMetadata: filterExternalMetadata(authCtx, schema, row.generated_metadata),
  // canView/canEdit/canDelete stay permissive placeholders (fine-grained per-relation-instance
  // ACL mirroring entity_grant is not in scope for #2569) — access is actually governed by the
  // workspace-level 'ent.edit'/'ws.view' capabilities checked in relationOperations.ts, plus
  // field-group access control on individual fields. canAdmin is new with #2708 and can be
  // computed directly from the relation's own owner team, mirroring getEntityCapabilities.
  canView: true,
  canEdit: true,
  canDelete: true,
  canAdmin: authCtx == null || checker.hasRelationPermission(authCtx, row, 'admin_relation'),
  ...row.data,
  ...(row.validation ? { _validation: row.validation } : {})
});

/**
 * Redacts relation instance data for an external response.
 *
 * Relation instances can outlive their schema metadata in imported or historical data. In that
 * case there is no trustworthy field definition or ACL to apply, so fail closed and expose no
 * relation field values. For a known schema, only currently declared field ids are retained before
 * applying the normal field-group access rules; this also prevents removed/unknown keys from
 * bypassing redaction.
 */
export const filterRelationFieldData = (
  authCtx: WorkspaceAuthorizationContext | null,
  schema: RelationSchemaDbResult | null | undefined,
  data: Record<string, unknown>
): Record<string, unknown> => {
  if (!schema) return {};

  const fieldIds = new Set(schema.fields.map(field => field.id));
  const declaredData = Object.fromEntries(
    Object.entries(data).filter(([fieldId]) => fieldIds.has(fieldId))
  );
  return filterRestrictedFieldGroups(authCtx, schema, declaredData, 'relation');
};

export const toRedactedApiRelation = (
  row: RelationDbResult,
  authCtx: WorkspaceAuthorizationContext | null,
  schema: RelationSchemaDbResult | null | undefined
): RelationRecord =>
  toApiRelation(
    {
      ...row,
      data: filterRelationFieldData(authCtx, schema, row.data)
    },
    authCtx,
    schema
  );
