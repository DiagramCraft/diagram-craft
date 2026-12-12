import type { DatabaseAdapter } from '../../db/database';
import type { AuthorizationContext } from '@arch-register/permissions';
import { PermissionChecker } from '@arch-register/permissions';

import { httpAssert } from '../../utils/httpAssert';

import { requireEntityAction } from '../auth/authorization';

import {
  handleError,
  buildEntityRelations,
  buildEntityDependents,
  buildBatchEntityDependents
} from './dataHelpers';

import { EntityDependents, EntityRelations } from '@arch-register/api-types/entityContract';

import { listAllCatalogEntities } from './entityLoader';
import { reconstructEntitiesAsOf } from './entitySnapshotReconstruction';
import { reconstructRelationsAsOf } from './relationSnapshotReconstruction';
import {
  availableRelationSchemaCatalog,
  availableSchemaCatalog,
  resolveEntitySchemaCatalogAt,
  resolveRelationSchemaCatalogAt
} from './schemaHistory';

const checker = new PermissionChecker();

export const getEntityRelations = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  authCtx: AuthorizationContext | null
): Promise<EntityRelations> => {
  try {
    const entity = await db.catalog.getEntity(workspace, id);
    httpAssert.present(entity, { status: 404, message: `Data record '${id}' not found` });
    if (authCtx)
      requireEntityAction(
        authCtx,
        entity,
        'view_entity',
        'You do not have access to view this entity'
      );
    const [schemas, entitiesRaw, typedRelations, relationSchemas] = await Promise.all([
      db.catalog.listSchemas(workspace),
      listAllCatalogEntities(db, workspace),
      db.relation.listRelationsForEntity(workspace, entity.id),
      db.relation.listRelationSchemas(workspace)
    ]);
    const entities = authCtx
      ? entitiesRaw.filter(row => checker.hasEntityPermission(authCtx, row, 'view_entity'))
      : entitiesRaw;
    return buildEntityRelations(
      entity,
      schemas,
      entities,
      authCtx,
      typedRelations,
      relationSchemas
    );
  } catch (error) {
    return handleError(error, 'Failed to retrieve data relations');
  }
};

export type RelationsSnapshot = {
  asOf: Date;
  includePlannedChanges?: boolean;
  projectId?: string;
};

const loadLiveRelationsData = async (db: DatabaseAdapter, workspace: string, ids: string[]) => {
  const [schemas, entitiesRaw, typedRelationsRaw, relationSchemas] = await Promise.all([
    db.catalog.listSchemas(workspace),
    listAllCatalogEntities(db, workspace),
    db.relation.listRelationsForEntities(workspace, ids),
    db.relation.listRelationSchemas(workspace)
  ]);
  return { schemas, entitiesRaw, typedRelationsRaw, relationSchemas };
};

// Same shape as the live data, but reconstructed as of the snapshot date
const loadSnapshotRelationsData = async (
  db: DatabaseAdapter,
  workspace: string,
  ids: string[],
  authCtx: AuthorizationContext | null,
  { asOf, includePlannedChanges = true, projectId }: RelationsSnapshot
) => {
  const [currentSchemas, currentRelationSchemas, entities, relations, projectLinks] =
    await Promise.all([
      db.catalog.listSchemas(workspace),
      db.relation.listRelationSchemas(workspace),
      reconstructEntitiesAsOf(db, workspace, asOf, authCtx, undefined, includePlannedChanges),
      reconstructRelationsAsOf(db, workspace, asOf, authCtx, undefined, includePlannedChanges),
      projectId
        ? db.project.projectEntities.listProjectEntityLinks(workspace, projectId)
        : Promise.resolve([])
    ]);
  const [schemaCatalog, relationSchemaCatalog] = await Promise.all([
    resolveEntitySchemaCatalogAt(db, workspace, currentSchemas, asOf),
    resolveRelationSchemaCatalogAt(db, workspace, currentRelationSchemas, asOf)
  ]);
  const linkedIds = new Set(
    projectLinks.filter(link => link.created_at <= asOf).map(link => link.entity_id)
  );
  const availableRelationSchemas = availableRelationSchemaCatalog(relationSchemaCatalog);
  const idSet = new Set(ids);
  const visibleRelations = relations.filter(row => availableRelationSchemas.has(row.schema_id));

  return {
    schemas: [...availableSchemaCatalog(schemaCatalog).values()],
    entitiesRaw: entities.filter(
      entity =>
        entity.project_id == null || entity.project_id === projectId || linkedIds.has(entity.id)
    ),
    typedRelationsRaw: {
      outgoing: visibleRelations.filter(row => idSet.has(row.in_entity_id)),
      incoming: visibleRelations.filter(row => idSet.has(row.out_entity_id))
    },
    relationSchemas: [...availableRelationSchemas.values()]
  };
};

export const getBatchEntityRelations = async (
  db: DatabaseAdapter,
  workspace: string,
  ids: string[],
  authCtx: AuthorizationContext | null,
  snapshot?: RelationsSnapshot
): Promise<Record<string, EntityRelations>> => {
  try {
    const { schemas, entitiesRaw, typedRelationsRaw, relationSchemas } = snapshot
      ? await loadSnapshotRelationsData(db, workspace, ids, authCtx, snapshot)
      : await loadLiveRelationsData(db, workspace, ids);
    const entities = authCtx
      ? entitiesRaw.filter(row => checker.hasEntityPermission(authCtx, row, 'view_entity'))
      : entitiesRaw;
    const entityLookup = new Map(entities.map(e => [e.id, e]));
    const typedOutgoingByEntity = new Map<string, typeof typedRelationsRaw.outgoing>();
    for (const row of typedRelationsRaw.outgoing) {
      if (!typedOutgoingByEntity.has(row.in_entity_id))
        typedOutgoingByEntity.set(row.in_entity_id, []);
      typedOutgoingByEntity.get(row.in_entity_id)!.push(row);
    }
    const typedIncomingByEntity = new Map<string, typeof typedRelationsRaw.incoming>();
    for (const row of typedRelationsRaw.incoming) {
      if (!typedIncomingByEntity.has(row.out_entity_id))
        typedIncomingByEntity.set(row.out_entity_id, []);
      typedIncomingByEntity.get(row.out_entity_id)!.push(row);
    }
    const result: Record<string, EntityRelations> = {};
    for (const id of ids) {
      const entity = entityLookup.get(id);
      if (!entity) continue;
      result[id] = buildEntityRelations(
        entity,
        schemas,
        entities,
        authCtx,
        {
          outgoing: typedOutgoingByEntity.get(id) ?? [],
          incoming: typedIncomingByEntity.get(id) ?? []
        },
        relationSchemas
      );
    }
    return result;
  } catch (error) {
    return handleError(error, 'Failed to retrieve batch entity relations');
  }
};

export const getEntityDependents = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  options: { transitive: boolean; maxDepth?: number },
  authCtx: AuthorizationContext | null
): Promise<EntityDependents> => {
  try {
    const [entity, schemas, entitiesRaw] = await Promise.all([
      db.catalog.getEntity(workspace, id),
      db.catalog.listSchemas(workspace),
      listAllCatalogEntities(db, workspace)
    ]);
    httpAssert.present(entity, { status: 404, message: `Data record '${id}' not found` });
    if (authCtx)
      requireEntityAction(
        authCtx,
        entity,
        'view_entity',
        'You do not have access to view this entity'
      );
    const entities = authCtx
      ? entitiesRaw.filter(row => checker.hasEntityPermission(authCtx, row, 'view_entity'))
      : entitiesRaw;
    const [typedRelationsRaw, relationSchemas] = await Promise.all([
      db.relation.listRelationsForEntities(
        workspace,
        entities.map(row => row.id)
      ),
      db.relation.listRelationSchemas(workspace)
    ]);
    const typedRelations = [
      ...new Map(
        [...typedRelationsRaw.outgoing, ...typedRelationsRaw.incoming].map(row => [row.id, row])
      ).values()
    ];
    return buildEntityDependents(
      entity.id,
      entities,
      schemas,
      options,
      authCtx,
      typedRelations,
      relationSchemas
    );
  } catch (error) {
    return handleError(error, 'Failed to retrieve entity dependents');
  }
};

export const getBatchEntityDependents = async (
  db: DatabaseAdapter,
  workspace: string,
  ids: string[],
  options: { transitive: boolean; maxDepth?: number },
  authCtx: AuthorizationContext | null
): Promise<Map<string, EntityDependents>> => {
  try {
    if (ids.length === 0) return new Map();

    const [schemas, entitiesRaw] = await Promise.all([
      db.catalog.listSchemas(workspace),
      listAllCatalogEntities(db, workspace)
    ]);
    const entities = authCtx
      ? entitiesRaw.filter(row => checker.hasEntityPermission(authCtx, row, 'view_entity'))
      : entitiesRaw;
    const entityIds = entities.map(row => row.id);
    const [typedRelationsRaw, relationSchemas] = await Promise.all([
      db.relation.listRelationsForEntities(workspace, entityIds),
      db.relation.listRelationSchemas(workspace)
    ]);
    const typedRelations = [
      ...new Map(
        [...typedRelationsRaw.outgoing, ...typedRelationsRaw.incoming].map(row => [row.id, row])
      ).values()
    ];
    return buildBatchEntityDependents(
      ids,
      entities,
      schemas,
      options,
      authCtx,
      typedRelations,
      relationSchemas
    );
  } catch (error) {
    return handleError(error, 'Failed to retrieve batch entity dependents');
  }
};
