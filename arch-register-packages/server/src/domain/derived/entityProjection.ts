import type { AuthorizationContext } from '@arch-register/permissions';
import { PermissionChecker } from '@arch-register/permissions';
import type { SchemaField } from '@arch-register/api-types/schemaContract';
import {
  isReferenceOrContainmentField,
  isTypedRelationField
} from '@arch-register/api-types/schemaContract';
import type { EntityDbResult, SchemaDbResult } from '../catalog/db/catalogDatabase';
import type { RelationDbResult, RelationSchemaDbResult } from '../catalog/db/relationDatabase';
import { decodeRefs } from '../../types';
import { filterLiveFieldGroups, isFieldViewRestricted } from '../auth/fieldGroupAccessControl';
import {
  canViewTypedRelation,
  canViewTypedRelationFromEndpoint
} from '../catalog/relationAccessControl';
import { filterRelationFieldData } from '../catalog/relationHelpers';

export type EntityProjectionOptions = {
  depth: number;
  authCtx?: AuthorizationContext | null;
};

type ReferrerEntry = { candidate: EntityDbResult; fieldId: string };

type ProjectionState = {
  entitiesById: Map<string, EntityDbResult>;
  schemasById: Map<string, SchemaDbResult>;
  relationSchemasById: Map<string, RelationSchemaDbResult>;
  relations: RelationDbResult[];
  authCtx: AuthorizationContext | null;
  // Indexes over data that is immutable for the lifetime of a context (ids, schema ids and
  // reference/containment values; none of these are derived). Entity and relation objects stay
  // live, so derived values written in place remain visible through the context.
  relationsByEndpoint: {
    in: Map<string, RelationDbResult[]>;
    out: Map<string, RelationDbResult[]>;
  };
  referrerEntries: Map<string, ReferrerEntry[]>;
};

/**
 * Reusable projection indexes. Build once per scan and pass to `buildEntityProjectionInContext`
 * instead of rebuilding workspace maps for every projected record.
 */
export type ProjectionContext = ProjectionState;

const endpointKey = (entityId: string, schemaId: string) => `${entityId}\u0000${schemaId}`;

const checker = new PermissionChecker();

const canViewEntity = (state: ProjectionState, entity: EntityDbResult) =>
  state.authCtx == null || checker.hasEntityPermission(state.authCtx, entity, 'view_entity');

const metadata = (entity: EntityDbResult) => ({
  id: entity.id,
  publicId: entity.public_id ?? entity.id,
  name: entity.name,
  slug: entity.slug,
  schemaId: entity.schema_id
});

const targetForRelation = (state: ProjectionState, relation: RelationDbResult, entityId: string) =>
  state.entitiesById.get(
    relation.in_entity_id === entityId ? relation.out_entity_id : relation.in_entity_id
  );

const typedRelationRowsForField = (
  state: ProjectionState,
  entity: EntityDbResult,
  field: Extract<SchemaField, { type: 'typedRelation' }>
) =>
  (field.direction === 'in' ? state.relationsByEndpoint.in : state.relationsByEndpoint.out).get(
    endpointKey(entity.id, field.relationSchemaId)
  ) ?? [];

const canExposeTypedRelation = (
  state: ProjectionState,
  entity: EntityDbResult,
  target: EntityDbResult,
  field: Extract<SchemaField, { type: 'typedRelation' }>,
  relation: RelationDbResult
) => {
  if (!canViewEntity(state, target)) return false;
  const entitySchema = state.schemasById.get(entity.schema_id);
  const targetSchema = state.schemasById.get(target.schema_id);
  if (isFieldViewRestricted(state.authCtx, entitySchema, field.id)) return false;
  return (
    canViewTypedRelation(
      state.authCtx,
      field.direction === 'in'
        ? [
            { schema: entitySchema, direction: 'in' },
            { schema: targetSchema, direction: 'out' }
          ]
        : [
            { schema: targetSchema, direction: 'in' },
            { schema: entitySchema, direction: 'out' }
          ],
      relation.schema_id,
      relation.owner
    ) &&
    (state.authCtx == null ||
      canViewTypedRelationFromEndpoint(
        state.authCtx,
        entitySchema,
        relation.schema_id,
        field.direction
      ))
  );
};

// Entities whose reference/containment fields point at `entity` (e.g. a Vendor's Contracts, via
// `Contract.vendor`). Exposed as `entity.referrers` on the root projection only.
const referrersOf = (state: ProjectionState, entity: EntityDbResult) => {
  const result: EntityDbResult[] = [];
  // Entries for one candidate are contiguous, which the `result.at(-1)` dedupe relies on.
  for (const { candidate, fieldId } of state.referrerEntries.get(entity.id) ?? []) {
    if (candidate.id === entity.id || result.at(-1) === candidate) continue;
    if (!canViewEntity(state, candidate)) continue;
    const schema = state.schemasById.get(candidate.schema_id);
    if (isFieldViewRestricted(state.authCtx, schema, fieldId)) continue;
    result.push(candidate);
  }
  return result;
};

const buildProjection = (
  entity: EntityDbResult,
  depth: number,
  state: ProjectionState,
  isRoot = false
): Record<string, unknown> => {
  const schema = state.schemasById.get(entity.schema_id);
  const visibleData = filterLiveFieldGroups(state.authCtx, schema, entity.data);
  const result: Record<string, unknown> = {
    ...visibleData,
    metadata: metadata(entity)
  };

  if (isRoot && depth > 0) {
    result['referrers'] = referrersOf(state, entity).map(referrer => ({
      ...buildProjection(referrer, 0, state),
      metadata: {
        ...metadata(referrer),
        schemaName: state.schemasById.get(referrer.schema_id)?.name
      }
    }));
  }

  if (depth <= 0 || !schema) {
    for (const field of schema?.fields.filter(isReferenceOrContainmentField) ?? []) {
      if (isFieldViewRestricted(state.authCtx, schema, field.id)) continue;
      const raw = visibleData[field.id];
      if (raw === undefined) continue;
      const ids = decodeRefs(raw).filter(targetId => {
        const target = state.entitiesById.get(targetId);
        return target != null && canViewEntity(state, target);
      });
      result[field.id] =
        field.type === 'reference' && field.maxCount !== 1 ? ids : (ids[0] ?? null);
    }
    for (const field of schema?.fields.filter(isTypedRelationField) ?? []) {
      const ids = typedRelationRowsForField(state, entity, field).flatMap(relation => {
        const target = targetForRelation(state, relation, entity.id);
        return target && canExposeTypedRelation(state, entity, target, field, relation)
          ? [target.id]
          : [];
      });
      result[field.id] = ids;
    }
    return result;
  }

  for (const field of schema.fields) {
    if (isReferenceOrContainmentField(field)) {
      if (isFieldViewRestricted(state.authCtx, schema, field.id)) continue;
      const raw = visibleData[field.id];
      if (raw === undefined) continue;
      const projected = decodeRefs(raw).flatMap(targetId => {
        const target = state.entitiesById.get(targetId);
        return target && canViewEntity(state, target)
          ? [buildProjection(target, depth - 1, state)]
          : [];
      });
      result[field.id] =
        field.type === 'reference' && field.maxCount !== 1 ? projected : (projected[0] ?? null);
    }

    if (isTypedRelationField(field)) {
      result[field.id] = typedRelationRowsForField(state, entity, field).flatMap(relation => {
        const target = targetForRelation(state, relation, entity.id);
        if (!target || !canExposeTypedRelation(state, entity, target, field, relation)) return [];
        const relationSchema = state.relationSchemasById.get(relation.schema_id);
        return [
          {
            ...filterRelationFieldData(state.authCtx, relationSchema, relation.data),
            entity: buildProjection(target, depth - 1, state)
          }
        ];
      });
    }
  }

  return result;
};

export const createProjectionContext = (
  entities: EntityDbResult[] | Map<string, EntityDbResult>,
  schemas: SchemaDbResult[],
  relations: RelationDbResult[],
  relationSchemas: RelationSchemaDbResult[],
  authCtx: AuthorizationContext | null = null
): ProjectionContext => {
  const entitiesById = Array.isArray(entities)
    ? new Map(entities.map(entity => [entity.id, entity]))
    : entities;
  const schemasById = new Map(schemas.map(schema => [schema.id, schema]));

  const relationsByEndpoint: ProjectionState['relationsByEndpoint'] = {
    in: new Map(),
    out: new Map()
  };
  const add = (index: Map<string, RelationDbResult[]>, key: string, relation: RelationDbResult) => {
    const list = index.get(key);
    if (list) list.push(relation);
    else index.set(key, [relation]);
  };
  for (const relation of relations) {
    add(relationsByEndpoint.in, endpointKey(relation.in_entity_id, relation.schema_id), relation);
    add(relationsByEndpoint.out, endpointKey(relation.out_entity_id, relation.schema_id), relation);
  }

  const referrerEntries = new Map<string, ReferrerEntry[]>();
  for (const candidate of entitiesById.values()) {
    for (const field of schemasById.get(candidate.schema_id)?.fields ?? []) {
      if (!isReferenceOrContainmentField(field)) continue;
      for (const targetId of new Set(decodeRefs(candidate.data[field.id]))) {
        const entry = { candidate, fieldId: field.id };
        const list = referrerEntries.get(targetId);
        if (list) list.push(entry);
        else referrerEntries.set(targetId, [entry]);
      }
    }
  }

  return {
    entitiesById,
    schemasById,
    relationSchemasById: new Map(relationSchemas.map(schema => [schema.id, schema])),
    relations,
    authCtx,
    relationsByEndpoint,
    referrerEntries
  };
};

export const buildEntityProjectionInContext = (
  entityId: string,
  context: ProjectionContext,
  depth: number
): Record<string, unknown> | null => {
  const entity = context.entitiesById.get(entityId);
  if (!entity) return null;
  return canViewEntity(context, entity)
    ? buildProjection(entity, Math.max(0, depth), context, true)
    : null;
};

export const buildEntityProjection = (
  entityId: string,
  entities: EntityDbResult[],
  schemas: SchemaDbResult[],
  relations: RelationDbResult[],
  relationSchemas: RelationSchemaDbResult[],
  options: EntityProjectionOptions
): Record<string, unknown> | null =>
  buildEntityProjectionInContext(
    entityId,
    createProjectionContext(entities, schemas, relations, relationSchemas, options.authCtx),
    options.depth
  );
