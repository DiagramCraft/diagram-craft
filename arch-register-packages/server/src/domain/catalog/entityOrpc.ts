import { implement } from '@orpc/server';
import type { DatabaseAdapter } from '../../db/database';
import { requireEntityAction, requireSchemaRead } from '../auth/authorization';
import type { AuthenticatedEvent } from '../../middleware/auth';
import { createOrpcHandler } from '../../utils/orpcHandler';
import { entityScoped, orpcErrorMiddleware, workspaceScoped } from '../../utils/orpcErrors';
import { httpAssert } from '../../utils/httpAssert';
import { buildEntityGrantInputs, parseEntityMutationPayload } from './dataHelpers';
import { logAudit } from '../audit/db/auditLogging';
import { importParse, importCommit } from './importOperations';
import {
  listEntitiesWithCount,
  countEntities,
  countRelations,
  getEntityFacets,
  getEntityTree,
  getEntity
} from './entityQueryOperations';
import { getTimelineMarkers, getTimelineViewData } from './entityTimelineOperations';
import {
  getEntityRelations,
  getBatchEntityRelations,
  getEntityDependents
} from './entityRelationshipOperations';
import { getEntityUsage } from './entityUsageOperations';
import { getEntityJsonProjection } from './entityProjectionOperations';
import {
  createEntityWithPayload,
  batchUpdateEntities,
  bulkCreateEntitiesWithPayloads,
  updateEntityWithPayload,
  cloneEntity,
  deleteEntity
} from './entityMutationOperations';
import { workspaceEntityContract } from '@arch-register/api-types/entityContract';
import { prepareEntityQueryRequest } from './entityQueryRequest';
import { downloadEntityImportTemplate, exportEntitiesCsv } from './entityCsvOperations';
import {
  parseAndValidateEntityQueryText,
  printEntityQueryText,
  type EnumCatalog
} from './entityQueryTextCompiler';
import { type RelationSchemaCatalog, type SchemaCatalog } from './entityQueryIRValidator';
import { diffEntityLandscapes } from './entityLandscapeDiffOperations';

type ORPCContext = {
  db: DatabaseAdapter;
  event: AuthenticatedEvent;
};

const entityRouter = implement(workspaceEntityContract)
  .$context<ORPCContext>()
  .use(orpcErrorMiddleware)
  .use(workspaceScoped)
  .use(entityScoped);

const entityHandlers = {
  list: entityRouter.entities.list.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const { query } = await prepareEntityQueryRequest(context.db, workspace, authCtx, input.query);
    return await listEntitiesWithCount(context.db, workspace, authCtx, {
      ...query,
      includeUsageCount: input.query.includeUsageCount,
      usageContext: input.query.includeUsageCount
        ? { workspaceSlug: input.params.workspace, event: context.event }
        : null
    });
  }),

  count: entityRouter.entities.count.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const { query } = await prepareEntityQueryRequest(context.db, workspace, authCtx, input.query);
    const total = await countEntities(context.db, workspace, authCtx, query);
    return { total };
  }),

  diff: entityRouter.entities.diff.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    return await diffEntityLandscapes(
      context.db,
      workspace,
      authCtx,
      input.body.from,
      input.body.to
    );
  }),

  facets: entityRouter.entities.facets.handler(async ({ context }) => {
    const { workspace, authCtx } = context;
    return await getEntityFacets(context.db, workspace, authCtx);
  }),

  timelineMarkers: entityRouter.entities.timelineMarkers.handler(async ({ context }) => {
    const { workspace, authCtx } = context;
    return await getTimelineMarkers(context.db, workspace, authCtx);
  }),

  timelineView: entityRouter.entities.timelineView.handler(async ({ input, context }) => {
    return await getTimelineViewData(
      context.db,
      input.params.workspace,
      input.body.ids,
      context.event
    );
  }),

  tree: entityRouter.entities.tree.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const { query } = await prepareEntityQueryRequest(context.db, workspace, authCtx, input.query, {
      collectionPolicy: 'reject'
    });
    return await getEntityTree(context.db, workspace, authCtx, {
      entityQuery: query.entityQuery,
      schemaId: query.schemaId,
      owner: query.owner,
      lifecycle: query.lifecycle,
      q: query.q,
      projectId: query.projectId,
      projectScope: query.projectScope,
      conditions: query.conditions,
      assessmentId: query.assessmentId,
      schemaIds: query.schemaIds,
      asOf: query.asOf,
      includePlannedChanges: query.includePlannedChanges,
      treeExpansion: input.query.treeExpansion,
      treeDepth: input.query.treeDepth
    });
  }),

  get: entityRouter.entities.get.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    return await getEntity(context.db, workspace, input.params.id, authCtx);
  }),

  json: entityRouter.entities.json.handler(async ({ input, context }) => {
    return await getEntityJsonProjection(
      context.db,
      context.workspace,
      input.params.id,
      input.query.depth,
      context.authCtx
    );
  }),

  relations: entityRouter.entities.relations.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    return await getEntityRelations(context.db, workspace, input.params.id, authCtx);
  }),

  batchRelations: entityRouter.entities.batchRelations.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const { ids, asOf, includePlannedChanges, projectId } = input.body;
    return await getBatchEntityRelations(
      context.db,
      workspace,
      ids,
      authCtx,
      asOf ? { asOf: new Date(asOf), includePlannedChanges, projectId } : undefined
    );
  }),

  dependents: entityRouter.entities.dependents.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const transitive = input.query?.transitive === 'true';
    const maxDepth = input.query?.maxDepth ? parseInt(input.query.maxDepth, 10) : undefined;
    return await getEntityDependents(
      context.db,
      workspace,
      input.params.id,
      { transitive, maxDepth },
      authCtx
    );
  }),

  usage: entityRouter.entities.usage.handler(async ({ input, context }) => {
    return await getEntityUsage(
      context.db,
      context.workspace,
      input.params.workspace,
      input.params.id,
      context.event,
      context.authCtx,
      input.query?.limit,
      input.query?.offset
    );
  }),

  create: entityRouter.entities.create.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const auditUser = context.event.context.user;
    return await createEntityWithPayload(
      context.db,
      workspace,
      parseEntityMutationPayload(input.body),
      authCtx,
      { id: auditUser.id, displayName: auditUser.display_name }
    );
  }),

  bulkCreate: entityRouter.entities.bulkCreate.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const auditUser = context.event.context.user;
    return await bulkCreateEntitiesWithPayloads(
      context.db,
      workspace,
      input.body.entities.map(parseEntityMutationPayload),
      authCtx,
      { id: auditUser.id, displayName: auditUser.display_name },
      input.body.provenance ? { provenance: input.body.provenance } : undefined
    );
  }),

  update: entityRouter.entities.update.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const auditUser = context.event.context.user;
    return await updateEntityWithPayload(
      context.db,
      workspace,
      input.params.id,
      parseEntityMutationPayload(input.body),
      authCtx,
      { id: auditUser.id, displayName: auditUser.display_name }
    );
  }),

  batchUpdate: entityRouter.entities.batchUpdate.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const auditUser = context.event.context.user;
    return {
      results: await batchUpdateEntities(context.db, workspace, input.body.patches, authCtx, {
        id: auditUser.id,
        displayName: auditUser.display_name
      })
    };
  }),

  clone: entityRouter.entities.clone.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const auditUser = context.event.context.user;
    return await cloneEntity(
      context.db,
      workspace,
      input.params.id,
      authCtx,
      { id: auditUser.id, displayName: auditUser.display_name },
      input.body?.project_id
    );
  }),

  remove: entityRouter.entities.remove.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const auditUser = context.event.context.user;
    return await deleteEntity(context.db, workspace, input.params.id, authCtx, {
      id: auditUser.id,
      displayName: auditUser.display_name
    });
  }),

  getAccess: entityRouter.entities.getAccess.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const entity = await context.db.catalog.getEntity(workspace, input.params.id);
    httpAssert.present(entity, {
      status: 404,
      message: `Data record '${input.params.id}' not found`
    });
    requireEntityAction(
      authCtx,
      entity,
      'view_entity',
      'You do not have access to view this entity'
    );
    const grants = await context.db.catalog.getEntityGrants(workspace, entity.id);
    return {
      owner: entity.owner,
      project_id: entity.project_id,
      approval_policy_override: entity.approval_policy_override ?? null,
      grants: grants.map(g => ({ ...g, created_at: g.created_at.toISOString() }))
    };
  }),

  updateAccess: entityRouter.entities.updateAccess.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const entity = await context.db.catalog.getEntity(workspace, input.params.id);
    httpAssert.present(entity, {
      status: 404,
      message: `Data record '${input.params.id}' not found`
    });
    requireEntityAction(
      authCtx,
      entity,
      'admin_entity',
      'You do not have permission to manage entity access'
    );
    const rows = buildEntityGrantInputs(workspace, entity.id, input.body.grants, new Date());
    const grants = await context.db.catalog.replaceEntityGrants(workspace, entity.id, rows);
    let current = entity;
    if (input.body.approval_policy_override !== undefined) {
      const updated = await context.db.catalog.setEntityApprovalPolicyOverride(
        workspace,
        entity.id,
        input.body.approval_policy_override
      );
      httpAssert.present(updated, {
        status: 409,
        message: 'Entity changed while access was updated'
      });
      await logAudit(context.db, {
        workspace,
        userId: context.event.context.user.id,
        userDisplayName: context.event.context.user.display_name,
        operation: 'update',
        entityType: 'entity',
        entityId: entity.id,
        entityName: entity.name,
        entitySlug: entity.slug,
        schemaId: entity.schema_id,
        changes: {
          old: { approval_policy_override: entity.approval_policy_override ?? null },
          new: { approval_policy_override: updated.approval_policy_override ?? null }
        },
        metadata: { approvalPolicyOverrideChanged: true }
      });
      current = updated;
    }
    return {
      owner: current.owner,
      project_id: current.project_id,
      approval_policy_override: current.approval_policy_override ?? null,
      grants: grants.map(g => ({ ...g, created_at: g.created_at.toISOString() }))
    };
  })
};

const buildQueryCatalogs = async (
  db: DatabaseAdapter,
  workspace: string
): Promise<{
  schemas: SchemaCatalog;
  enums: EnumCatalog;
  relationSchemas: RelationSchemaCatalog;
}> => {
  const [schemas, enums, relationSchemas] = await Promise.all([
    db.catalog.listSchemas(workspace),
    db.catalog.listEnums(workspace),
    db.relation.listRelationSchemas(workspace)
  ]);
  return {
    schemas: new Map(schemas.map(schema => [schema.id, schema])),
    enums: new Map(enums.map(en => [en.id, en])),
    relationSchemas: new Map(relationSchemas.map(schema => [schema.id, schema]))
  };
};

const entityQueryTextHandlers = {
  parseText: entityRouter.entityQueryText.parseText.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const { schemas, enums, relationSchemas } = await buildQueryCatalogs(context.db, workspace);
    return parseAndValidateEntityQueryText(
      input.query.text,
      schemas,
      enums,
      authCtx,
      relationSchemas
    );
  }),

  countText: entityRouter.entityQueryText.countText.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const { schemas, enums, relationSchemas } = await buildQueryCatalogs(context.db, workspace);
    const parsed = parseAndValidateEntityQueryText(
      input.query.text,
      schemas,
      enums,
      authCtx,
      relationSchemas
    );
    if (!parsed.ok) return parsed;

    if (parsed.query.root_kind === 'relation') {
      requireSchemaRead(authCtx);
      const total = await countRelations(context.db, workspace, authCtx, {
        relationQuery: parsed.query
      });
      return { ok: true as const, total };
    }
    const { query } = await prepareEntityQueryRequest(context.db, workspace, authCtx, {
      entityQuery: parsed.query
    });
    const total = await countEntities(context.db, workspace, authCtx, query);
    return { ok: true as const, total };
  }),

  printText: entityRouter.entityQueryText.printText.handler(async ({ input, context }) => {
    const { workspace } = context;
    const { schemas, relationSchemas } = await buildQueryCatalogs(context.db, workspace);
    return {
      text: printEntityQueryText(input.body.query, schemas, relationSchemas, {
        pretty: input.body.pretty ?? false
      })
    };
  })
};

const entityTransferHandlers = {
  importParse: entityRouter.entities.importParse.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    return await importParse(context.db, authCtx, {
      workspace,
      schemaId: input.body.schemaId,
      csvContent: input.body.csvContent
    });
  }),

  importCommit: entityRouter.entities.importCommit.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const auditUser = context.event.context.user;
    return await importCommit(context.db, authCtx, {
      workspace,
      schemaId: input.body.schemaId,
      entities: input.body.entities as Array<Record<string, unknown> & { _existingId?: string }>,
      auditUser: { id: auditUser.id, display_name: auditUser.display_name }
    });
  }),

  exportCsv: entityRouter.entities.exportCsv.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    const { query } = await prepareEntityQueryRequest(context.db, workspace, authCtx, input.query);
    return exportEntitiesCsv(context.db, workspace, authCtx, query);
  }),

  downloadTemplate: entityRouter.entities.downloadTemplate.handler(async ({ input, context }) => {
    const { workspace, authCtx } = context;
    return downloadEntityImportTemplate(context.db, workspace, authCtx, input.params.schemaId);
  })
};

export const workspaceEntityORPCRouter = entityRouter.router({
  entityQueryText: entityQueryTextHandlers,
  entities: {
    ...entityHandlers,
    ...entityTransferHandlers
  }
});

export const createWorkspaceEntityORPCHandler = (db: DatabaseAdapter) =>
  createOrpcHandler(workspaceEntityORPCRouter, {
    context: event => ({ db, event: event as AuthenticatedEvent })
  });
