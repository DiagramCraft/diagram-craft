import type { TimelineViewData } from '@arch-register/api-types/entityContract';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';
import type { EntityDbResult, EntityVersionSummaryDbResult } from './db/catalogDatabase';
import { runAuthorizedOperation } from '../operation';
import { PermissionChecker, type AuthorizationContext } from '@arch-register/permissions';
import { canAccessProject } from '../auth/authorization';
import { handleError } from './dataHelpers';
import { canViewTypedRelation } from './relationAccessControl';
import { listAllRelations } from './relationOperations';

const checker = new PermissionChecker();

const visibleEntityIds = (authCtx: AuthorizationContext, entities: EntityDbResult[]) =>
  entities
    .filter(entity => checker.hasEntityPermission(authCtx, entity, 'view_entity'))
    .map(entity => entity.id);

const listVisibleProjectIds = async (
  db: DatabaseAdapter,
  workspace: string,
  authCtx: AuthorizationContext
) => {
  const projects = await db.project.projects.listProjects(workspace);
  return projects
    .filter(project => canAccessProject(authCtx, project.owner))
    .map(project => project.id);
};

const listVisibleRelationIds = async (
  db: DatabaseAdapter,
  workspace: string,
  authCtx: AuthorizationContext,
  entities: EntityDbResult[]
) => {
  // Match the schema-read gate and typed relation check used by the workspace relation reader.
  if (!checker.hasWorkspaceCapability(authCtx, 'ws.view')) return [];

  const [relations, schemas] = await Promise.all([
    listAllRelations(db, workspace, {}),
    db.catalog.listSchemas(workspace)
  ]);
  const schemaById = new Map(schemas.map(schema => [schema.id, schema]));
  const schemaByEntityId = new Map(
    entities.map(entity => [entity.id, schemaById.get(entity.schema_id)])
  );
  return relations
    .filter(relation =>
      canViewTypedRelation(
        authCtx,
        [
          { schema: schemaByEntityId.get(relation.in_entity_id), direction: 'in' },
          { schema: schemaByEntityId.get(relation.out_entity_id), direction: 'out' }
        ],
        relation.schema_id,
        relation.owner
      )
    )
    .map(relation => relation.id);
};

export const getTimelineMarkers = async (
  db: DatabaseAdapter,
  workspace: string,
  authCtx: AuthorizationContext
) => {
  try {
    const entities = await db.catalog.listEntities(workspace);
    const [projectIds, relationIds] = await Promise.all([
      listVisibleProjectIds(db, workspace, authCtx),
      listVisibleRelationIds(db, workspace, authCtx, entities)
    ]);
    return await db.catalog.listTimelineMarkers(workspace, {
      entityIds: visibleEntityIds(authCtx, entities),
      relationIds,
      projectIds
    });
  } catch (error) {
    return handleError(error, 'Failed to retrieve timeline markers');
  }
};

const serializeTimelineVersion = (version: EntityVersionSummaryDbResult) => ({
  ...version,
  created_at: version.created_at.toISOString(),
  created_by_name: version.created_by_name
});

export const getTimelineViewData = async (
  db: DatabaseAdapter,
  workspace: string,
  ids: string[],
  event: AuthenticatedEvent
): Promise<Record<string, TimelineViewData>> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to retrieve timeline view data',
    operation: async ({ ws, authCtx }) => {
      const requestedIds = [...new Set(ids)];
      if (requestedIds.length === 0) return {};

      const entities = await db.catalog.listEntitiesByIds(ws, requestedIds);
      const visibleIds = new Set(visibleEntityIds(authCtx, entities));
      const entityIds = requestedIds.filter(id => visibleIds.has(id));
      if (entityIds.length === 0) return {};

      const [versions, changes, projectIds] = await Promise.all([
        db.catalog.listEntityVersionsByIds(ws, entityIds),
        db.changeCase.listTimelineMembersByEntities(ws, entityIds),
        listVisibleProjectIds(db, ws, authCtx)
      ]);
      const visibleProjectIds = new Set(projectIds);

      const result: Record<string, TimelineViewData> = {};
      for (const entityId of entityIds) {
        result[entityId] = { versions: [], projectChanges: [] };
      }

      for (const version of versions) {
        result[version.record_id]?.versions.push(serializeTimelineVersion(version));
      }

      for (const change of changes) {
        if (
          change.changeCase.project_id != null &&
          !visibleProjectIds.has(change.changeCase.project_id)
        ) {
          continue;
        }
        const data = result[change.member.entity_id];
        if (!data) continue;
        data.projectChanges.push({
          changeCase: {
            id: change.changeCase.id,
            workspace: change.changeCase.workspace,
            project_id: change.changeCase.project_id,
            status: change.changeCase.status,
            name: change.changeCase.name,
            description: change.changeCase.description,
            target_date: change.changeCase.effective_date,
            milestone_id: change.changeCase.milestone_id,
            commit_message: change.revisionMessage,
            created_at: change.changeCase.created_at.toISOString(),
            updated_at: change.changeCase.updated_at.toISOString(),
            applied_at:
              change.changeCase.status === 'applied'
                ? (change.changeCase.closed_at?.toISOString() ?? null)
                : null
          },
          member: {
            id: change.member.id,
            entity_id: change.member.entity_id,
            base_version: change.member.base_version,
            applied_version_id: change.member.applied_version_id
          }
        });
      }

      return result;
    }
  });
