import type { AuthorizationContext } from '@arch-register/permissions';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';
import { httpAssert } from '../../utils/httpAssert';
import { runAuthorizedOperation } from '../operation';
import { canAccessProject, requireEntityAction, requireProjectAccess } from '../auth/authorization';
import {
  filterKnownRestrictedFieldGroups,
  type FieldGroupSchemaShape
} from '../auth/fieldGroupAccessControl';
import { getEntitySchemaAt, getRelationSchemaAt } from './schemaHistory';
import type { ChangeCaseDbResult, ChangeCaseMemberDbResult } from './db/changeCaseDatabase';
import type { ChangeCase, ChangeCaseMember } from '@arch-register/api-types/changeCaseContract';
import { asRecord, getCaseOrThrow, getProjectOrThrow } from './changeCaseContext';
import { canViewTypedRelation } from './relationAccessControl';
import type { SchemaDbResult } from './db/catalogDatabase';
import { getRelationProposalData } from './relationHelpers';

type MemberVisibility = { kind: 'entity' } | { kind: 'relation'; dataVisible: boolean };

const redactMemberStateData = (
  state: Record<string, unknown>,
  authCtx: AuthorizationContext | null,
  schema: FieldGroupSchemaShape | null,
  visibility: MemberVisibility
): Record<string, unknown> => {
  if (visibility.kind === 'relation' && !visibility.dataVisible) return { ...state, data: {} };
  const data = state['data'];
  if (data == null) return state;
  return {
    ...state,
    data: filterKnownRestrictedFieldGroups(authCtx, schema, asRecord(data), visibility.kind)
  };
};

/** A member's state carries `in_entity_id`/`out_entity_id` only when it belongs to a relation. */
const memberStateEndpoints = (member: ChangeCaseMemberDbResult) => {
  const state =
    member.base_state['in_entity_id'] != null ? member.base_state : member.proposed_state;
  const inEntityId = state['in_entity_id'];
  const outEntityId = state['out_entity_id'];
  return typeof inEntityId === 'string' && typeof outEntityId === 'string'
    ? {
        in_entity_id: inEntityId,
        out_entity_id: outEntityId,
        schema_id: String(state['schema_id'] ?? '')
      }
    : null;
};

const cacheById = <T>(load: (id: string) => Promise<T>) => {
  const pendingById = new Map<string, Promise<T>>();
  return (id: string) => {
    const pending = pendingById.get(id);
    if (pending) return pending;
    const result = load(id);
    pendingById.set(id, result);
    return result;
  };
};

const createRelationReader = (
  db: DatabaseAdapter,
  ws: string,
  authCtx: AuthorizationContext | null
) => {
  let schemaCatalog: Promise<Map<string, SchemaDbResult>> | undefined;
  const getEndpointSchema = cacheById(async entityId => {
    const entity = await db.catalog.getEntity(ws, entityId);
    if (!entity) return undefined;
    schemaCatalog ??= db.catalog
      .listSchemas(ws)
      .then(schemas => new Map(schemas.map(schema => [schema.id, schema])));
    return (await schemaCatalog).get(entity.schema_id);
  });
  const getRelation = cacheById(id => db.relation.getRelation(ws, id));

  const canView = async (relation: {
    in_entity_id: string;
    out_entity_id: string;
    schema_id: string;
    owner?: string | null;
  }) => {
    if (authCtx == null) return true;
    const [inSchema, outSchema] = await Promise.all([
      getEndpointSchema(relation.in_entity_id),
      getEndpointSchema(relation.out_entity_id)
    ]);
    return canViewTypedRelation(
      authCtx,
      [
        { schema: inSchema, direction: 'in' },
        { schema: outSchema, direction: 'out' }
      ],
      relation.schema_id,
      relation.owner
    );
  };

  const getMemberVisibility = async (
    member: ChangeCaseMemberDbResult
  ): Promise<MemberVisibility> => {
    const endpoints = memberStateEndpoints(member);
    if (!endpoints) return { kind: 'entity' };
    if (authCtx == null) return { kind: 'relation', dataVisible: true };

    // Historical members can outlive the relation. Only a live row can grant owner-team access.
    const relation = await getRelation(member.entity_id);
    return { kind: 'relation', dataVisible: await canView(relation ?? endpoints) };
  };

  return { getRelation, canView, getMemberVisibility };
};

/** Serializes an already-authorized case using the latest revision and per-member field access. */
export const toApiChangeCase = async (
  db: DatabaseAdapter,
  ws: string,
  changeCase: ChangeCaseDbResult,
  authCtx: AuthorizationContext | null,
  relationReader = createRelationReader(db, ws, authCtx)
): Promise<ChangeCase> => {
  const revision = await db.changeCase.getLatestRevision(ws, changeCase.id);
  const members = revision ? await db.changeCase.listMembers(ws, revision.id) : [];
  const asOf = revision?.created_at ?? changeCase.updated_at;
  const getEntitySchema = cacheById(id => getEntitySchemaAt(db, ws, id, asOf));
  const getRelationSchema = cacheById(id => getRelationSchemaAt(db, ws, id, asOf));
  const apiMembers = await Promise.all(
    members.map(async member => {
      const visibility = await relationReader.getMemberVisibility(member);
      if (visibility.kind === 'relation' && !visibility.dataVisible) {
        return toApiMember(member, authCtx, null, null, visibility);
      }

      const getSchema = visibility.kind === 'relation' ? getRelationSchema : getEntitySchema;
      const baseSchemaId = member.base_state['schema_id'];
      const proposedSchemaId =
        visibility.kind === 'relation'
          ? baseSchemaId
          : (member.proposed_state['schema_id'] ?? baseSchemaId);
      const [baseSchema, proposedSchema] = await Promise.all([
        typeof baseSchemaId === 'string' ? getSchema(baseSchemaId) : null,
        typeof proposedSchemaId === 'string' ? getSchema(proposedSchemaId) : null
      ]);
      return toApiMember(member, authCtx, baseSchema, proposedSchema, visibility);
    })
  );
  return {
    id: changeCase.id,
    workspace: changeCase.workspace,
    project_id: changeCase.project_id,
    status: changeCase.status,
    name: changeCase.name,
    description: changeCase.description,
    target_date: changeCase.effective_date,
    milestone_id: changeCase.milestone_id,
    commit_message: revision?.message ?? null,
    created_at: changeCase.created_at.toISOString(),
    updated_at: changeCase.updated_at.toISOString(),
    applied_at:
      changeCase.status === 'applied' ? (changeCase.closed_at?.toISOString() ?? null) : null,
    members: apiMembers
  };
};

export const toApiMember = (
  member: ChangeCaseMemberDbResult,
  authCtx: AuthorizationContext | null,
  baseSchema: FieldGroupSchemaShape | null,
  proposedSchema: FieldGroupSchemaShape | null,
  visibility: MemberVisibility
): ChangeCaseMember => ({
  id: member.id,
  kind: visibility.kind,
  entity_id: member.entity_id,
  relation_id: visibility.kind === 'relation' ? member.entity_id : null,
  base_version: member.base_version,
  base_state: redactMemberStateData(member.base_state, authCtx, baseSchema, visibility),
  proposed_state: redactMemberStateData(
    visibility.kind === 'relation'
      ? {
          ...Object.fromEntries(
            Object.entries(member.base_state).filter(([key]) =>
              Object.hasOwn(member.proposed_state, key)
            )
          ),
          data:
            getRelationProposalData(member.proposed_state) ?? asRecord(member.base_state['data'])
        }
      : member.proposed_state,
    authCtx,
    visibility.kind === 'relation' ? baseSchema : proposedSchema,
    visibility
  ),
  applied_version_id: member.applied_version_id
});

const listVisibleRecordCases = async (
  db: DatabaseAdapter,
  ws: string,
  recordId: string,
  authCtx: AuthorizationContext,
  relationReader = createRelationReader(db, ws, authCtx)
): Promise<ChangeCase[]> => {
  const rows = await db.changeCase.listCasesByEntity(ws, recordId);
  const projectIds = new Set(rows.map(row => row.project_id).filter(id => id != null));
  const projects = await Promise.all(
    [...projectIds].map(id => db.project.projects.getProject(ws, id))
  );
  const visibleProjectIds = new Set(
    projects.flatMap(project =>
      project && canAccessProject(authCtx, project.owner) ? [project.id] : []
    )
  );
  const visibleCases = rows.filter(
    row => row.project_id != null && visibleProjectIds.has(row.project_id)
  );
  return Promise.all(
    visibleCases.map(row => toApiChangeCase(db, ws, row, authCtx, relationReader))
  );
};

export const listChangeCasesByProject = async (
  db: DatabaseAdapter,
  workspace: string,
  projectId: string,
  event: AuthenticatedEvent
): Promise<ChangeCase[]> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to retrieve change cases',
    operation: async ({ ws, authCtx }) => {
      const project = await getProjectOrThrow(db, ws, projectId);
      requireProjectAccess(authCtx, project.owner);

      const rows = await db.changeCase.listCasesByProject(ws, project.id);
      const relationReader = createRelationReader(db, ws, authCtx);
      return Promise.all(rows.map(row => toApiChangeCase(db, ws, row, authCtx, relationReader)));
    }
  });
};

export const listChangeCasesByEntity = async (
  db: DatabaseAdapter,
  workspace: string,
  entityId: string,
  event: AuthenticatedEvent
): Promise<ChangeCase[]> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to retrieve change cases',
    operation: async ({ ws, authCtx }) => {
      const entity = await db.catalog.getEntity(ws, entityId);
      httpAssert.present(entity, { status: 404, message: `Data record '${entityId}' not found` });
      requireEntityAction(
        authCtx,
        entity,
        'view_entity',
        'You do not have access to view this entity'
      );

      return listVisibleRecordCases(db, ws, entity.id, authCtx);
    }
  });
};

export const listChangeCasesByRelation = async (
  db: DatabaseAdapter,
  workspace: string,
  relationId: string,
  event: AuthenticatedEvent
): Promise<ChangeCase[]> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to retrieve change cases',
    operation: async ({ ws, authCtx }) => {
      const relationReader = createRelationReader(db, ws, authCtx);
      const relation = await relationReader.getRelation(relationId);
      httpAssert.present(relation, { status: 404, message: `Relation '${relationId}' not found` });
      httpAssert.true(await relationReader.canView(relation), {
        status: 404,
        message: `Relation '${relationId}' not found`
      });

      return listVisibleRecordCases(db, ws, relation.id, authCtx, relationReader);
    }
  });
};

export const getChangeCase = async (
  db: DatabaseAdapter,
  workspace: string,
  projectId: string,
  caseId: string,
  event: AuthenticatedEvent
): Promise<ChangeCase> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'entity', workspace: workspace },
    fallback: 'Failed to retrieve change case',
    operation: async ({ ws, authCtx }) => {
      const project = await getProjectOrThrow(db, ws, projectId);
      requireProjectAccess(authCtx, project.owner);

      const changeCase = await getCaseOrThrow(db, ws, caseId);
      httpAssert.true(
        changeCase.project_id === project.id && changeCase.purpose === 'planned_change',
        {
          status: 404,
          message: `Change case '${caseId}' not found`
        }
      );
      return toApiChangeCase(db, ws, changeCase, authCtx);
    }
  });
};
