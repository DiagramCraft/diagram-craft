import type { DatabaseAdapter } from '../../db/database';
import type { EntityDbResult, SchemaDbResult } from '../catalog/db/catalogDatabase';
import type { RelationDbResult } from '../catalog/db/relationDatabase';
import { decodeRefs } from '../../types';
import {
  buildEnumValueLookup,
  materializeDerivedFields,
  type DerivedCurrencyConversion,
  type DerivedEnumValues
} from './derivedFields';
import {
  buildEntityProjectionInContext,
  createProjectionContext,
  type ProjectionContext
} from './entityProjection';
import { buildRelationProjectionInContext } from './relationProjection';
import { createLogger } from '../../utils/logger';

const logger = createLogger('derived-recalculation');

type EntityEdge = {
  kind: 'reference' | 'containment' | 'typedRelation';
  fieldId?: string;
  relationSchemaId?: string;
  relationId?: string;
};

const stableStringify = (value: unknown): string => {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value as Record<string, unknown>)
    .sort()
    .map(
      key => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`
    )
    .join(',')}}`;
};

const valuesEqual = (left: unknown, right: unknown) =>
  stableStringify(left) === stableStringify(right);

const connect = (
  neighborsByEntityId: Map<string, Map<string, EntityEdge>>,
  leftId: string,
  rightId: string,
  edge: EntityEdge
) => {
  if (leftId === rightId) return;
  const left = neighborsByEntityId.get(leftId) ?? new Map<string, EntityEdge>();
  if (!left.has(rightId)) left.set(rightId, edge);
  neighborsByEntityId.set(leftId, left);

  const right = neighborsByEntityId.get(rightId) ?? new Map<string, EntityEdge>();
  if (!right.has(leftId)) right.set(leftId, edge);
  neighborsByEntityId.set(rightId, right);
};

/** Ids referenced by an entity's reference/containment fields, per the given schema. */
export const referenceTargetIds = (
  schema: Pick<SchemaDbResult, 'fields'> | null | undefined,
  data: Record<string, unknown>
): string[] =>
  (schema?.fields ?? [])
    .filter(field => field.type === 'reference' || field.type === 'containment')
    .flatMap(field => decodeRefs(data[field.id]));

const buildNeighborIndex = (entities: EntityDbResult[], schemas: SchemaDbResult[]) => {
  const entityById = new Map(entities.map(entity => [entity.id, entity]));
  const schemaById = new Map(schemas.map(schema => [schema.id, schema]));
  const neighborsByEntityId = new Map<string, Map<string, EntityEdge>>();

  for (const entity of entities) {
    const schema = schemaById.get(entity.schema_id);
    for (const field of schema?.fields ?? []) {
      if (field.type !== 'reference' && field.type !== 'containment') continue;
      for (const targetId of decodeRefs(entity.data[field.id])) {
        if (!entityById.has(targetId)) continue;
        connect(neighborsByEntityId, entity.id, targetId, {
          kind: field.type,
          fieldId: field.id
        });
      }
    }
  }

  return { entityById, neighborsByEntityId };
};

const affectedEntityIds = (
  entities: EntityDbResult[],
  neighborsByEntityId: Map<string, Map<string, EntityEdge>>,
  changedEntityIds: string[] | undefined
) => {
  if (!changedEntityIds || changedEntityIds.length === 0) {
    return new Set(entities.map(entity => entity.id));
  }

  const entityIds = new Set(entities.map(entity => entity.id));
  return connectedClosure(
    [...new Set(changedEntityIds)].filter(id => entityIds.has(id)),
    neighborsByEntityId
  );
};

/** Seeds plus everything reachable from them over the (undirected) entity graph. */
const connectedClosure = (
  seedIds: Iterable<string>,
  neighborsByEntityId: Map<string, Map<string, EntityEdge>>,
  allowed?: Set<string>
) => {
  const result = new Set<string>();
  const queue = [...seedIds];
  queue.forEach(id => result.add(id));

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    for (const neighborId of neighborsByEntityId.get(currentId)?.keys() ?? []) {
      if (result.has(neighborId) || (allowed && !allowed.has(neighborId))) continue;
      result.add(neighborId);
      queue.push(neighborId);
    }
  }

  return result;
};

/** Allowed option values per workspace enum, used to validate derived select results. */
export const loadDerivedEnumValues = async (
  db: DatabaseAdapter,
  workspace: string
): Promise<DerivedEnumValues | undefined> =>
  typeof db.catalog?.listEnums === 'function'
    ? buildEnumValueLookup(await db.catalog.listEnums(workspace))
    : undefined;

/**
 * The workspace currency and latest exchange-rate snapshot, injected as `entity.fx` so currency
 * rollups (e.g. Vendor spend) are converted like the metrics rollup does. `undefined` when rates
 * are not available yet (the daily scan fills them in once they are).
 */
const loadCurrencyConversion = async (
  db: DatabaseAdapter,
  workspace: string
): Promise<DerivedCurrencyConversion | undefined> => {
  if (
    typeof db.workspace?.getSupportedCurrencies !== 'function' ||
    typeof db.currencyRates?.getLatestSnapshot !== 'function'
  ) {
    return undefined;
  }
  const [config, snapshot] = await Promise.all([
    db.workspace.getSupportedCurrencies(workspace),
    db.currencyRates.getLatestSnapshot()
  ]);
  if (!snapshot || !config.default_currency) return undefined;
  return { targetCurrency: config.default_currency, rates: snapshot.rates };
};

/**
 * Recalculates materialized entity derived values against the current one-hop entity graph.
 *
 * The default is a full workspace scan. Callers may provide changed entity ids to limit the
 * recalculation to their connected components, but no persistent dependency index is maintained.
 * This function is transaction-safe and intentionally does not create audit/version records for
 * derived-only updates. After the entity pass it also re-materializes relation derived fields
 * (#3091) whose relation touches a changed/affected entity.
 */
export const recalculateEntityDerivedFields = async (
  db: DatabaseAdapter,
  workspace: string,
  changedEntityIds?: string[],
  // Threaded into derived evaluation so time-dependent fields (`<root>.now`) resolve against a
  // caller-controlled instant; the recurring scan job passes the real current time.
  now: Date = new Date(),
  attemptsLeft = 3
): Promise<boolean> => {
  // Small unit-test adapters often exercise the low-level mutation helpers without providing the
  // complete catalog/relation surface. Production adapters always provide these methods.
  if (
    typeof db.catalog.listEntities !== 'function' ||
    typeof db.catalog.listSchemas !== 'function' ||
    typeof db.relation.listRelationsForEntities !== 'function'
  ) {
    return false;
  }

  const [entities, schemas] = await Promise.all([
    db.catalog.listEntities(workspace),
    db.catalog.listSchemas(workspace)
  ]);
  const relationRows = await db.relation.listRelationsForEntities(
    workspace,
    entities.map(entity => entity.id)
  );
  // Every relation between loaded entities appears in both lists; keep the first occurrence of each id.
  const relationsById = new Map<string, RelationDbResult>();
  for (const row of [...relationRows.outgoing, ...relationRows.incoming]) {
    if (!relationsById.has(row.id)) relationsById.set(row.id, row);
  }
  const allTypedRelations: RelationDbResult[] = [...relationsById.values()];
  const relationSchemas =
    typeof db.relation.listRelationSchemas === 'function'
      ? await db.relation.listRelationSchemas(workspace)
      : [];

  const fx = await loadCurrencyConversion(db, workspace);
  const enumValues = await loadDerivedEnumValues(db, workspace);

  const { entityById, neighborsByEntityId } = buildNeighborIndex(entities, schemas);
  for (const relation of allTypedRelations) {
    if (!entityById.has(relation.in_entity_id) || !entityById.has(relation.out_entity_id)) {
      continue;
    }
    connect(neighborsByEntityId, relation.in_entity_id, relation.out_entity_id, {
      kind: 'typedRelation',
      relationSchemaId: relation.schema_id,
      relationId: relation.id
    });
  }

  const schemaById = new Map(schemas.map(schema => [schema.id, schema]));
  const affected = affectedEntityIds(entities, neighborsByEntityId, changedEntityIds);
  let lastChangedIds = new Set<string>();
  let lastChangedRelationIds = new Set<string>();
  const workingEntities = new Map(
    entities.map(entity => [entity.id, { ...entity, data: { ...entity.data } }])
  );
  // Relation derived values are exposed to entity formulas, so entity and relation passes are
  // alternated in memory until both are stable. Nothing is persisted before convergence.
  const workingRelations: RelationDbResult[] = allTypedRelations.map(relation => ({
    ...relation,
    data: { ...relation.data }
  }));
  const fullScan = !changedEntityIds || changedEntityIds.length === 0;
  const maxPasses = Math.max(2, affected.size + 1);
  const maxOuterPasses = Math.max(3, affected.size + 1);
  let stable = false;
  // Built once: entity/relation objects are mutated in place, so the indexes stay valid.
  const projectionContext = createProjectionContext(
    workingEntities,
    schemas,
    workingRelations,
    relationSchemas
  );
  const sortedAffected = [...affected].sort();

  for (let outer = 0; outer < maxOuterPasses && !stable; outer += 1) {
    let entitiesStable = false;
    for (let pass = 0; pass < maxPasses; pass += 1) {
      let changed = false;
      lastChangedIds = new Set<string>();
      for (const entityId of sortedAffected) {
        const entity = workingEntities.get(entityId);
        const schema = entity ? schemaById.get(entity.schema_id) : undefined;
        if (!entity || !schema?.fields.some(field => field.type === 'derived')) continue;

        const projection = buildEntityProjectionInContext(entity.id, projectionContext, 1);

        const nextData = materializeDerivedFields(
          schema.fields,
          entity.data,
          { objectType: 'entity', objectId: entity.id },
          schema.groups ?? [],
          projection ?? entity.data,
          now,
          fx,
          enumValues
        );
        if (valuesEqual(entity.data, nextData)) continue;
        entity.data = nextData;
        changed = true;
        lastChangedIds.add(entityId);
      }

      if (!changed) {
        entitiesStable = true;
        break;
      }
    }
    if (!entitiesStable) break;

    lastChangedRelationIds = computeRelationDerived({
      relations: workingRelations,
      relationSchemas,
      projectionContext,
      affected,
      fullScan,
      now,
      enumValues
    });
    if (lastChangedRelationIds.size === 0) stable = true;
  }

  if (!stable) {
    // Only clear what is still changing plus everything connected to it; unrelated components
    // that converged keep their calculated values.
    const seeds = new Set(lastChangedIds);
    for (const relation of workingRelations) {
      if (!lastChangedRelationIds.has(relation.id)) continue;
      seeds.add(relation.in_entity_id);
      seeds.add(relation.out_entity_id);
    }
    const nonConverging = connectedClosure(seeds, neighborsByEntityId, affected);
    logger.error(
      'Derived-field recalculation did not converge; clearing non-converging derived values',
      {
        workspace,
        entityCount: nonConverging.size,
        changingEntityIds: [...seeds].sort().slice(0, 10)
      }
    );
    for (const entityId of nonConverging) {
      const entity = workingEntities.get(entityId);
      const schema = entity ? schemaById.get(entity.schema_id) : undefined;
      if (!entity || !schema) continue;
      for (const field of schema.fields) {
        if (field.type === 'derived') delete entity.data[field.id];
      }
    }
    const relationSchemaById = new Map(relationSchemas.map(schema => [schema.id, schema]));
    for (const relation of workingRelations) {
      if (!nonConverging.has(relation.in_entity_id) && !nonConverging.has(relation.out_entity_id)) {
        continue;
      }
      for (const field of relationSchemaById.get(relation.schema_id)?.fields ?? []) {
        if (field.type === 'derived') delete relation.data[field.id];
      }
    }
  }

  const staleIds = new Set<string>();
  for (const entityId of [...affected].sort()) {
    const original = entityById.get(entityId);
    const recalculated = workingEntities.get(entityId);
    if (!original || !recalculated || valuesEqual(original.data, recalculated.data)) continue;
    // Persist only derived keys, and only if the row is still at the version we calculated from;
    // otherwise a concurrent user edit would be reverted (or the value computed from stale data).
    const schema = schemaById.get(original.schema_id);
    const applied = await db.catalog.updateEntityDerivedFields(
      workspace,
      entityId,
      recalculated.data,
      {
        derivedKeys: (schema?.fields ?? []).filter(f => f.type === 'derived').map(f => f.id),
        expectedVersion: original.version
      }
    );
    if (applied === false) staleIds.add(entityId);
  }

  const staleRelationEndpointIds = await persistRelationDerived({
    db,
    workspace,
    originals: allTypedRelations,
    relations: workingRelations,
    relationSchemas
  });
  for (const id of staleRelationEndpointIds) staleIds.add(id);

  // Rows edited while we were calculating were skipped above. Recalculate them (and their
  // neighbours) from freshly read data; give up after a few attempts — the next mutation or scan
  // will converge them.
  if (staleIds.size > 0) {
    if (attemptsLeft > 1) {
      return await recalculateEntityDerivedFields(
        db,
        workspace,
        [...staleIds],
        now,
        attemptsLeft - 1
      );
    }
    logger.warn('Derived-field recalculation skipped rows edited concurrently', {
      workspace,
      count: staleIds.size
    });
  }

  return true;
};

type RelationSchemas = Awaited<ReturnType<DatabaseAdapter['relation']['listRelationSchemas']>>;

/**
 * Second recalculation direction (#3091): a relation's derived fields are a pure function of the
 * relation's own fields plus the entities it connects (`in` / `out` endpoints and `entityRelation`
 * targets). Entity formulas may in turn read relation derived values, so the caller alternates this
 * pass with the entity pass until both are stable (#4076). Mutates `relations` in memory only and
 * returns the ids of relations whose data changed.
 */
const computeRelationDerived = ({
  relations,
  relationSchemas,
  projectionContext,
  affected,
  fullScan,
  now,
  enumValues
}: {
  relations: RelationDbResult[];
  relationSchemas: RelationSchemas;
  projectionContext: ProjectionContext;
  affected: Set<string>;
  fullScan: boolean;
  now: Date;
  enumValues: Awaited<ReturnType<typeof loadDerivedEnumValues>>;
}) => {
  const changedIds = new Set<string>();
  const relationSchemaById = new Map(relationSchemas.map(schema => [schema.id, schema]));
  const touchesAffected = (
    relation: RelationDbResult,
    schema: (typeof relationSchemas)[number]
  ) => {
    if (fullScan) return true;
    if (affected.has(relation.in_entity_id) || affected.has(relation.out_entity_id)) return true;
    return schema.fields.some(field => {
      if (field.type !== 'entityRelation') return false;
      const raw = relation.data[field.id];
      return (
        Array.isArray(raw) && raw.some(id => typeof id === 'string' && affected.has(id as string))
      );
    });
  };

  for (const relation of relations) {
    const schema = relationSchemaById.get(relation.schema_id);
    if (!schema) continue;
    if (!schema.fields.some(field => field.type === 'derived')) continue;
    if (!touchesAffected(relation, schema)) continue;

    const projection = buildRelationProjectionInContext(relation, projectionContext, {
      depth: 1
    });
    const nextData = materializeDerivedFields(
      schema.fields,
      relation.data,
      { objectType: 'relation', objectId: relation.id },
      schema.groups ?? [],
      projection,
      now,
      undefined,
      enumValues
    );
    if (valuesEqual(relation.data, nextData)) continue;
    relation.data = nextData;
    changedIds.add(relation.id);
  }
  return changedIds;
};

/** Persists relation derived values that differ from the originally loaded rows. */
const persistRelationDerived = async ({
  db,
  workspace,
  originals,
  relations,
  relationSchemas
}: {
  db: DatabaseAdapter;
  workspace: string;
  originals: RelationDbResult[];
  relations: RelationDbResult[];
  relationSchemas: RelationSchemas;
}) => {
  // Endpoint entity ids of relations whose write was skipped because the relation changed
  // concurrently; the caller retries them.
  const stale = new Set<string>();
  if (typeof db.relation.updateRelationDerivedFields !== 'function') return stale;

  const originalById = new Map(originals.map(relation => [relation.id, relation]));
  const relationSchemaById = new Map(relationSchemas.map(schema => [schema.id, schema]));
  for (const relation of relations) {
    const original = originalById.get(relation.id);
    const schema = relationSchemaById.get(relation.schema_id);
    if (!original || !schema || valuesEqual(original.data, relation.data)) continue;
    const applied = await db.relation.updateRelationDerivedFields(
      workspace,
      relation.id,
      relation.data,
      {
        derivedKeys: schema.fields.filter(f => f.type === 'derived').map(f => f.id),
        expectedVersion: original.version
      }
    );
    if (applied === false) {
      stale.add(relation.in_entity_id);
      stale.add(relation.out_entity_id);
    }
  }
  return stale;
};
