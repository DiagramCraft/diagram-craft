import { randomUUID } from 'node:crypto';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthorizationContext } from '@arch-register/permissions';
import { slugify } from '../../utils/http';
import { httpAssert } from '../../utils/httpAssert';

import {
  requireEntityAction,
  requireCanCreateTopLevelEntity,
  requireWorkspaceCapability
} from '../auth/authorization';

import type { EntityMutationActor } from './entityMutations';
import { createEntityWithAudit, updateEntityWithAudit, entityToBaseState } from './entityMutations';
import { logAudit, flattenEntityAuditFields } from '../audit/db/auditLogging';
import { toApiEntity } from './entityHelpers';

import {
  handleError,
  parseEntityMutationPayload,
  resolveCreateOwner,
  getEntityParentsFromPayload,
  getLifecycleValues,
  getTeamIds,
  normalizeEntityRelationFields,
  relationFields
} from './dataHelpers';
import type { EntityMutationPayload } from './dataHelpers';
import { formatPublicId } from '../../utils/publicIds';
import { computeEntityCompleteness } from '../../utils/completeness';

import type {
  EntityBatchPatch,
  EntityBatchResult,
  EntityRecord
} from '@arch-register/api-types/entityContract';

import { listAllCatalogEntities } from './entityLoader';

import type {
  Entity,
  EntityDbCreate,
  EntityDbResult,
  EntityVersionKind,
  SchemaDbResult
} from './db/catalogDatabase';
import { entityRequiresApproval } from './entityChangeOperations';
import { assertNoExternalEntityFieldWrites } from './entityValidation';
import { normalizeEntityScalarFields } from './entityScalarValues';
import { equalEntityValue } from './entityDiff';
import { requireNoRestrictedFieldWrites } from '../auth/fieldGroupAccessControl';
import type { ExternalMetadata } from '@arch-register/api-types/common';
import {
  applyExternalFieldUpdate,
  assertExternalUpdateOnlyChangesTarget,
  assertValidExternalUpdateTarget
} from '../externalMetadata/externalMetadataHelpers';
import { assertNoDerivedFieldWrites } from '../derived/derivedFields';
import {
  isTypedRelationField,
  type TypedRelationField
} from '@arch-register/api-types/schemaContract';
import {
  applyRelationFieldDelta,
  resolveTypedRelationFieldCardinalityChanges
} from './relationFieldMutations';
import { requireTypedRelationEdit, requireTypedRelationFieldEdit } from './relationAccessControl';
import {
  assertRelationEndpointPairUniqueness,
  assertTypedRelationCardinality
} from './relationHelpers';
import { withCatalogMutationTransaction } from './mutationTransaction';
import { recalculateEntityDerivedFields } from '../derived/derivedRecalculation';
import { assertEntityGraphValid, validateEntityGraph } from './entityValidationRules';
import { getWorkspaceEnumDefinitions } from './enumOptions';

type SupportedCurrencyLookup = (
  workspace: string
) => Promise<{ currencies: Array<{ code: string }> }>;

const entityVersionConflict = {
  status: 412,
  message: 'The entity was changed by someone else after it was loaded'
};

const getSupportedCurrencyCodes = async (db: DatabaseAdapter, workspace: string) => {
  // Keep lightweight test and extension adapters working while all production workspace
  // implementations expose supported-currency configuration.
  const lookup = (db.workspace as { getSupportedCurrencies?: SupportedCurrencyLookup })
    .getSupportedCurrencies;
  if (lookup == null) return null;
  const config = await lookup.call(db.workspace, workspace);
  return new Set(config.currencies.map(currency => currency.code));
};

const addValidationResult = (
  entity: EntityRecord,
  summary: Awaited<ReturnType<typeof validateEntityGraph>>
) => {
  const current = summary.results.find(result => result.entityId === entity._uid);
  return current && current.warnings.length > 0 ? { ...entity, _validation: current } : entity;
};

export const allocateEntityPublicId = async (
  db: DatabaseAdapter,
  workspace: string,
  schemaId: string,
  timestamp: Date
) => {
  const schema = await db.catalog.getSchema(workspace, schemaId);
  httpAssert.present(schema, { status: 404, message: `Schema '${schemaId}' not found` });
  httpAssert.present(schema.key_prefix, {
    status: 409,
    message: `Schema '${schemaId}' is missing a key prefix`
  });
  const sequenceNumber = await db.workspace.allocatePublicId(schema.key_prefix, timestamp);
  return formatPublicId(schema.key_prefix, sequenceNumber);
};
export const createEntityWithPayload = async (
  db: DatabaseAdapter,
  workspace: string,
  payload: EntityMutationPayload,
  authCtx: AuthorizationContext | null,
  actor: EntityMutationActor
): Promise<EntityRecord> => {
  const lifecycleValues = await getLifecycleValues(db, workspace);
  const lifecycle =
    payload.requestedLifecycle && lifecycleValues.has(payload.requestedLifecycle)
      ? payload.requestedLifecycle
      : null;
  const target_lifecycle =
    payload.requestedTargetLifecycle && lifecycleValues.has(payload.requestedTargetLifecycle)
      ? payload.requestedTargetLifecycle
      : null;
  const target_lifecycle_date = payload.requestedTargetLifecycleDate ?? null;
  const teamIds = await getTeamIds(db, workspace);

  try {
    const [schema, entities, currencyConfig, enumDefinitions] = await Promise.all([
      db.catalog.getSchema(workspace, payload.schemaId),
      listAllCatalogEntities(db, workspace),
      getSupportedCurrencyCodes(db, workspace),
      getWorkspaceEnumDefinitions(db, workspace)
    ]);
    httpAssert.present(schema, {
      status: 404,
      message: `Schema '${payload.schemaId}' not found`
    });
    let normalizedFields = normalizeEntityRelationFields({
      schema,
      fields: payload.fields,
      entities
    });
    normalizedFields = normalizeEntityScalarFields({
      schemaFields: schema.fields,
      fields: normalizedFields,
      supportedCurrencies: currencyConfig ?? undefined,
      enumDefinitions
    });
    assertNoDerivedFieldWrites(schema.fields, normalizedFields);
    assertNoExternalEntityFieldWrites(schema.fields, {}, normalizedFields);
    if (authCtx) {
      requireNoRestrictedFieldWrites(
        authCtx,
        schema,
        Object.keys(normalizedFields),
        'You do not have permission to set one or more restricted fields on this entity'
      );
    }
    const entityLookup = new Map(entities.map(entity => [entity.id, entity]));
    const parents = getEntityParentsFromPayload(schema, normalizedFields, entityLookup);
    const fallbackOwner = (await db.workspace.listTeams(workspace))[0]?.id ?? null;
    const owner = resolveCreateOwner(
      payload.requestedOwner,
      parents,
      schema,
      teamIds,
      fallbackOwner
    );

    if (authCtx) {
      if (parents.length > 0) {
        parents.forEach(parent =>
          requireEntityAction(
            authCtx,
            parent,
            'create_child',
            'You do not have permission to add children under one or more parent entities'
          )
        );
      } else {
        requireCanCreateTopLevelEntity(
          authCtx,
          owner,
          'Top-level entity creation requires membership in the resolved owner team or a platform admin role'
        );
      }
    }

    const timestamp = new Date();
    return await withCatalogMutationTransaction(db, async tx => {
      const publicId = await allocateEntityPublicId(tx, workspace, payload.schemaId, timestamp);
      const row = await createEntityWithAudit(tx, {
        workspace,
        actor,
        entity: {
          id: randomUUID(),
          workspace,
          public_id: publicId,
          slug: payload.slug,
          namespace: payload.namespace,
          name: payload.name,
          description: payload.description,
          owner,
          lifecycle,
          target_lifecycle,
          target_lifecycle_date,
          tags: payload.tags,
          links: payload.links,
          schema_id: payload.schemaId,
          data: normalizedFields,
          project_id: payload.projectId,
          created_at: timestamp,
          updated_at: timestamp,
          completeness: computeEntityCompleteness(
            { description: payload.description, owner, lifecycle, data: normalizedFields },
            schema
          )
        }
      });

      const recalculatedAvailable = await recalculateEntityDerivedFields(tx, workspace, [row.id]);
      const recalculated = recalculatedAvailable
        ? ((await tx.catalog.getEntity(workspace, row.id)) ?? row)
        : row;
      const validation = await validateEntityGraph(tx, workspace, [row.id]);
      assertEntityGraphValid(validation);
      return addValidationResult(toApiEntity(recalculated, authCtx, schema), validation);
    });
  } catch (error) {
    return handleError(error, 'Failed to create data record');
  }
};

export const createEntity = async (
  db: DatabaseAdapter,
  workspace: string,
  body: Record<string, unknown>,
  authCtx: AuthorizationContext | null,
  actor: EntityMutationActor
): Promise<EntityRecord> =>
  createEntityWithPayload(db, workspace, parseEntityMutationPayload(body), authCtx, actor);

type BulkEntityDraft = {
  payload: ReturnType<typeof parseEntityMutationPayload>;
  schema: SchemaDbResult;
  entity: EntityDbCreate;
};

const canonicalizeBulkRelationFields = (
  fields: Record<string, unknown>,
  schema: SchemaDbResult,
  nameToId: Map<string, string>
) => {
  const normalized = { ...fields };
  for (const field of relationFields(schema.fields)) {
    let value = normalized[field.id];
    if (value == null && normalized[field.name] != null) {
      value = normalized[field.name];
      delete normalized[field.name];
    }

    if (typeof value !== 'string') continue;
    const names = value
      .split(',')
      .map(name => name.trim())
      .filter(Boolean);
    normalized[field.id] = names.map(name => {
      const id = nameToId.get(name.toLowerCase());
      httpAssert.present(id, {
        status: 400,
        message: `${field.name} references unknown batch entity '${name}'`
      });
      return id;
    });
  }
  return normalized;
};

const resolveBulkOwners = (
  drafts: BulkEntityDraft[],
  existingEntities: EntityDbResult[],
  teamIds: Set<string>,
  fallbackOwner: string | null
) => {
  const existingById = new Map(existingEntities.map(entity => [entity.id, entity]));
  const draftById = new Map(drafts.map(draft => [draft.entity.id, draft]));
  const resolving = new Set<string>();

  const resolveOwner = (draft: BulkEntityDraft): string | null => {
    const explicit = draft.payload.requestedOwner;
    if (explicit && teamIds.has(explicit)) return explicit;
    if (draft.entity.owner) return draft.entity.owner;
    if (resolving.has(draft.entity.id)) {
      return draft.schema.default_owner && teamIds.has(draft.schema.default_owner)
        ? draft.schema.default_owner
        : fallbackOwner;
    }

    resolving.add(draft.entity.id);
    const parentIds = relationFields(draft.schema.fields)
      .filter(field => field.type === 'containment')
      .flatMap(field => {
        const value = draft.entity.data[field.id];
        return Array.isArray(value)
          ? value.filter((id): id is string => typeof id === 'string')
          : [];
      });
    for (const parentId of parentIds) {
      const parent = existingById.get(parentId);
      const owner =
        parent?.owner ?? (draftById.get(parentId) ? resolveOwner(draftById.get(parentId)!) : null);
      if (owner && teamIds.has(owner)) {
        draft.entity.owner = owner;
        resolving.delete(draft.entity.id);
        return owner;
      }
    }
    resolving.delete(draft.entity.id);
    const owner =
      draft.schema.default_owner && teamIds.has(draft.schema.default_owner)
        ? draft.schema.default_owner
        : fallbackOwner && teamIds.has(fallbackOwner)
          ? fallbackOwner
          : null;
    draft.entity.owner = owner;
    return owner;
  };

  drafts.forEach(resolveOwner);
};

export const bulkCreateEntitiesWithPayloads = async (
  db: DatabaseAdapter,
  workspace: string,
  payloads: EntityMutationPayload[],
  authCtx: AuthorizationContext | null,
  actor: EntityMutationActor,
  auditMetadata?: Record<string, unknown>
): Promise<EntityRecord[]> => {
  try {
    return await db.core.transaction(async tx => {
      const nameToId = new Map<string, string>();
      for (const payload of payloads) {
        const key = payload.name.trim().toLowerCase();
        httpAssert.string(key, { message: '_name is required' });
        httpAssert.true(!nameToId.has(key), {
          status: 400,
          message: `Duplicate batch entity name '${payload.name}'`
        });
        nameToId.set(key, randomUUID());
      }

      const [
        schemas,
        existingEntities,
        lifecycleValues,
        teamRows,
        currencyConfig,
        enumDefinitions
      ] = await Promise.all([
        tx.catalog.listSchemas(workspace),
        listAllCatalogEntities(tx, workspace),
        getLifecycleValues(tx, workspace),
        tx.workspace.listTeams(workspace),
        getSupportedCurrencyCodes(tx, workspace),
        getWorkspaceEnumDefinitions(tx, workspace)
      ]);
      const schemaById = new Map(schemas.map(schema => [schema.id, schema]));
      const teamIds = new Set(teamRows.map(team => team.id));
      const fallbackOwner = teamRows[0]?.id ?? null;
      const timestamp = new Date();

      const drafts: BulkEntityDraft[] = payloads.map(payload => {
        const schema = schemaById.get(payload.schemaId);
        httpAssert.present(schema, {
          status: 404,
          message: `Schema '${payload.schemaId}' not found`
        });
        const lifecycle =
          payload.requestedLifecycle && lifecycleValues.has(payload.requestedLifecycle)
            ? payload.requestedLifecycle
            : null;
        const targetLifecycle =
          payload.requestedTargetLifecycle && lifecycleValues.has(payload.requestedTargetLifecycle)
            ? payload.requestedTargetLifecycle
            : null;
        return {
          payload,
          schema,
          entity: {
            id: nameToId.get(payload.name.trim().toLowerCase())!,
            workspace,
            public_id: '',
            slug: payload.slug,
            namespace: payload.namespace,
            name: payload.name,
            description: payload.description,
            owner: null,
            lifecycle,
            target_lifecycle: targetLifecycle,
            target_lifecycle_date: payload.requestedTargetLifecycleDate,
            tags: payload.tags,
            links: payload.links,
            schema_id: payload.schemaId,
            data: canonicalizeBulkRelationFields(payload.fields, schema, nameToId),
            project_id: payload.projectId,
            created_at: timestamp,
            updated_at: timestamp,
            // Placeholder — recomputed below once owner resolution and relation-field
            // normalization (which run after this draft is built) have settled.
            completeness: 0
          }
        };
      });

      resolveBulkOwners(drafts, existingEntities, teamIds, fallbackOwner);
      const allEntities: Entity[] = [...existingEntities, ...drafts.map(draft => draft.entity)];
      const entityLookup = new Map(allEntities.map(entity => [entity.id, entity]));

      for (const draft of drafts) {
        draft.entity.data = normalizeEntityRelationFields({
          schema: draft.schema,
          fields: draft.entity.data,
          entities: allEntities
        });
        draft.entity.data = normalizeEntityScalarFields({
          schemaFields: draft.schema.fields,
          fields: draft.entity.data,
          supportedCurrencies: currencyConfig ?? undefined,
          enumDefinitions
        });
        assertNoDerivedFieldWrites(draft.schema.fields, draft.entity.data);
        assertNoExternalEntityFieldWrites(draft.schema.fields, {}, draft.entity.data);
        const parents = getEntityParentsFromPayload(draft.schema, draft.entity.data, entityLookup);
        if (authCtx) {
          requireNoRestrictedFieldWrites(
            authCtx,
            draft.schema,
            Object.keys(draft.entity.data),
            'You do not have permission to set one or more restricted fields on this entity'
          );
          if (parents.length > 0) {
            parents.forEach(parent =>
              requireEntityAction(
                authCtx,
                parent,
                'create_child',
                'You do not have permission to add children under one or more parent entities'
              )
            );
          } else {
            requireCanCreateTopLevelEntity(
              authCtx,
              draft.entity.owner,
              'Top-level entity creation requires membership in the resolved owner team or a platform admin role'
            );
          }
        }
      }

      for (const draft of drafts) {
        draft.entity.public_id = await allocateEntityPublicId(
          tx,
          workspace,
          draft.entity.schema_id,
          timestamp
        );
      }

      const created: EntityRecord[] = [];
      const createdRows: Array<{ id: string; schema: BulkEntityDraft['schema'] }> = [];
      for (const draft of drafts) {
        draft.entity.completeness = computeEntityCompleteness(draft.entity, draft.schema);
        const row = await createEntityWithAudit(tx, {
          workspace,
          actor,
          entity: draft.entity,
          auditMetadata
        });
        created.push(toApiEntity(row, authCtx, draft.schema));
        createdRows.push({ id: row.id, schema: draft.schema });
      }
      const recalculatedAvailable = await recalculateEntityDerivedFields(tx, workspace);
      const validation = await validateEntityGraph(
        tx,
        workspace,
        createdRows.map(createdRow => createdRow.id)
      );
      assertEntityGraphValid(validation);
      return Promise.all(
        createdRows.map(async ({ id, schema }, index) => {
          const row = recalculatedAvailable ? await tx.catalog.getEntity(workspace, id) : null;
          return row
            ? addValidationResult(toApiEntity(row, authCtx, schema), validation)
            : created[index]!;
        })
      );
    });
  } catch (error) {
    return handleError(error, 'Failed to create data records');
  }
};

export const bulkCreateEntities = async (
  db: DatabaseAdapter,
  workspace: string,
  bodies: Record<string, unknown>[],
  authCtx: AuthorizationContext | null,
  actor: EntityMutationActor
): Promise<EntityRecord[]> =>
  bulkCreateEntitiesWithPayloads(
    db,
    workspace,
    bodies.map(parseEntityMutationPayload),
    authCtx,
    actor
  );

export const updateEntityWithPayload = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  payload: EntityMutationPayload,
  authCtx: AuthorizationContext | null,
  actor: EntityMutationActor,
  versionOptions?: {
    versionKind?: EntityVersionKind;
    appliedCaseRevisionId?: string | null;
    projectId?: string;
    expectedVersion?: number;
  }
): Promise<EntityRecord> => {
  const lifecycleValues = await getLifecycleValues(db, workspace);
  const lifecycle =
    payload.requestedLifecycle && lifecycleValues.has(payload.requestedLifecycle)
      ? payload.requestedLifecycle
      : null;
  const target_lifecycle =
    payload.requestedTargetLifecycle && lifecycleValues.has(payload.requestedTargetLifecycle)
      ? payload.requestedTargetLifecycle
      : null;
  const target_lifecycle_date = payload.requestedTargetLifecycleDate ?? null;
  const teamIds = await getTeamIds(db, workspace);
  const owner =
    payload.requestedOwner && teamIds.has(payload.requestedOwner) ? payload.requestedOwner : null;

  try {
    return await db.core.transaction(async tx => {
      const [oldRow, schema, globalEntities, projectEntities, enumDefinitions] = await Promise.all([
        tx.catalog.getEntity(workspace, id),
        tx.catalog.getSchema(workspace, payload.schemaId),
        listAllCatalogEntities(tx, workspace),
        versionOptions?.projectId
          ? listAllCatalogEntities(tx, workspace, {
              projectId: versionOptions.projectId,
              projectScope: 'project'
            })
          : Promise.resolve([]),
        getWorkspaceEnumDefinitions(tx, workspace)
      ]);
      const entities = [
        ...new Map(
          [...globalEntities, ...projectEntities].map(entity => [entity.id, entity])
        ).values()
      ];
      httpAssert.present(oldRow, { status: 404, message: `Data record '${id}' not found` });
      const expectedVersion = versionOptions?.expectedVersion;
      if (expectedVersion !== undefined) {
        httpAssert.true((oldRow.version ?? 1) === expectedVersion, entityVersionConflict);
      }
      httpAssert.present(schema, {
        status: 404,
        message: `Schema '${payload.schemaId}' not found`
      });
      httpAssert.true(!(await entityRequiresApproval(tx, workspace, schema, oldRow)), {
        status: 409,
        statusText: 'Conflict',
        message: 'This entity requires an approved change proposal before it can be edited'
      });
      if (authCtx) {
        if (payload.external) {
          requireEntityAction(
            authCtx,
            oldRow,
            'view_entity',
            'You do not have permission to view this entity'
          );
          requireWorkspaceCapability(
            authCtx,
            'ent.external_update',
            'You do not have permission to perform external updates on entities'
          );
        } else {
          requireEntityAction(
            authCtx,
            oldRow,
            'edit_entity',
            'You do not have permission to edit this entity'
          );
        }
      }
      const isCasePromotion =
        versionOptions?.versionKind === 'case_applied' &&
        versionOptions.projectId != null &&
        oldRow.project_id === versionOptions.projectId &&
        payload.projectId == null;
      if (
        authCtx &&
        (owner !== oldRow.owner || (payload.projectId !== oldRow.project_id && !isCasePromotion))
      ) {
        requireEntityAction(
          authCtx,
          oldRow,
          'admin_entity',
          'You do not have permission to change ownership or project assignment'
        );
      }

      let normalizedFields = normalizeEntityRelationFields({
        schema,
        fields: { ...oldRow.data, ...payload.fields },
        entities
      });
      const currencyConfig = await getSupportedCurrencyCodes(tx, workspace);
      normalizedFields = normalizeEntityScalarFields({
        schemaFields: schema.fields,
        fields: normalizedFields,
        supportedCurrencies: currencyConfig ?? undefined,
        enumDefinitions,
        previousFields: oldRow.data
      });
      // Check only what the client submitted — `normalizedFields` also carries any derived value
      // materialized onto `oldRow.data`, which is not a write attempt (it is re-derived below).
      assertNoDerivedFieldWrites(schema.fields, payload.fields);
      if (authCtx) {
        const changedFieldIds = Object.keys(normalizedFields).filter(
          fieldId => !equalEntityValue(oldRow.data[fieldId], normalizedFields[fieldId])
        );
        requireNoRestrictedFieldWrites(
          authCtx,
          schema,
          changedFieldIds,
          'You do not have permission to edit one or more restricted fields on this entity'
        );
      }

      const timestamp = new Date();
      let nextGeneratedMetadata: ExternalMetadata | undefined;
      let auditMetadata: Record<string, unknown> | undefined;
      if (payload.external) {
        assertValidExternalUpdateTarget(
          schema.fields,
          payload.external,
          oldRow.data,
          normalizedFields
        );
        assertExternalUpdateOnlyChangesTarget(
          payload.external.fieldId,
          oldRow.data,
          normalizedFields
        );
        httpAssert.true(payload.schemaId === oldRow.schema_id, {
          status: 400,
          message: 'An external update cannot change the entity schema'
        });
        httpAssert.true(payload.name === oldRow.name, {
          status: 400,
          message: 'An external update cannot change the entity name'
        });
        httpAssert.true(payload.slug === oldRow.slug, {
          status: 400,
          message: 'An external update cannot change the entity slug'
        });
        httpAssert.true(payload.namespace === oldRow.namespace, {
          status: 400,
          message: 'An external update cannot change the entity namespace'
        });
        httpAssert.true(payload.description === oldRow.description, {
          status: 400,
          message: 'An external update cannot change the entity description'
        });
        httpAssert.true(payload.requestedOwner === oldRow.owner, {
          status: 400,
          message: 'An external update cannot change the entity owner'
        });
        httpAssert.true(payload.requestedLifecycle === oldRow.lifecycle, {
          status: 400,
          message: 'An external update cannot change the entity lifecycle'
        });
        httpAssert.true(payload.requestedTargetLifecycle === oldRow.target_lifecycle, {
          status: 400,
          message: 'An external update cannot change the target lifecycle'
        });
        httpAssert.true(payload.requestedTargetLifecycleDate === oldRow.target_lifecycle_date, {
          status: 400,
          message: 'An external update cannot change the target lifecycle date'
        });
        httpAssert.true(JSON.stringify(payload.tags) === JSON.stringify(oldRow.tags), {
          status: 400,
          message: 'An external update cannot change entity tags'
        });
        httpAssert.true(JSON.stringify(payload.links) === JSON.stringify(oldRow.links), {
          status: 400,
          message: 'An external update cannot change entity links'
        });
        httpAssert.true(payload.projectId === oldRow.project_id, {
          status: 400,
          message: 'An external update cannot change entity project assignment'
        });
        nextGeneratedMetadata = {
          ...(oldRow.generated_metadata ?? {}),
          [payload.external.fieldId]: applyExternalFieldUpdate(
            payload.external.fieldId,
            payload.external,
            timestamp
          )
        };
        auditMetadata = {
          external_kind: payload.external.kind,
          external_field_id: payload.external.fieldId,
          source: payload.external.source,
          status: payload.external.status,
          requestId: payload.external.requestId ?? null,
          explanation: payload.external.explanation ?? null,
          failureNotice: payload.external.failureNotice ?? null
        };
      } else {
        assertNoExternalEntityFieldWrites(schema.fields, oldRow.data, normalizedFields);
      }

      if (Object.keys(payload.relations).length > 0) {
        const typedRelationFieldById = new Map(
          schema.fields.filter(isTypedRelationField).map(field => [field.id, field])
        );
        const fieldDeltas: Array<{
          field: TypedRelationField;
          delta: (typeof payload.relations)[string];
          unbound: boolean;
        }> = [];
        for (const [fieldId, delta] of Object.entries(payload.relations)) {
          const projectedField = typedRelationFieldById.get(fieldId);
          if (projectedField) {
            requireTypedRelationFieldEdit(authCtx, schema, projectedField);
            fieldDeltas.push({ field: projectedField, delta, unbound: false });
            continue;
          }

          if (delta.relationSchemaId === undefined || delta.direction === undefined) {
            httpAssert.true(false, {
              status: 400,
              message: `'${fieldId}' is not a typedRelation field on schema '${schema.name}'`
            });
            continue;
          }
          const relationSchemaId = delta.relationSchemaId;
          const direction = delta.direction;
          const relationSchema = await tx.relation.getRelationSchema(workspace, relationSchemaId);
          httpAssert.present(relationSchema, {
            status: 400,
            message: `Relation schema '${relationSchemaId}' not found`
          });
          const endpointSchemaIds =
            direction === 'in' ? relationSchema.in_schema_ids : relationSchema.out_schema_ids;
          httpAssert.true(endpointSchemaIds === 'any' || endpointSchemaIds.includes(schema.id), {
            status: 400,
            message: `Entity schema '${schema.name}' is not an allowed ${direction} endpoint for relation schema '${relationSchema.name}'`
          });
          if (authCtx) {
            requireTypedRelationEdit(authCtx, [{ schema, direction }], relationSchema.id);
          }
          const field: TypedRelationField = {
            id: fieldId,
            name: relationSchema.name,
            requirementLevel: null,
            type: 'typedRelation',
            relationSchemaId: relationSchema.id,
            direction,
            minCount: 0,
            maxCount: -1
          };
          fieldDeltas.push({ field, delta, unbound: true });
        }

        const cardinalityChanges = (
          await Promise.all(
            fieldDeltas.map(({ field, delta }) =>
              resolveTypedRelationFieldCardinalityChanges(tx, {
                workspace,
                ownerEntityId: oldRow.id,
                field,
                delta
              })
            )
          )
        ).flat();
        await assertTypedRelationCardinality(tx, workspace, cardinalityChanges);
        await assertRelationEndpointPairUniqueness(tx, workspace, cardinalityChanges);

        // Apply every removal before any addition so a single entity mutation can replace a
        // relation with another relation for the same unique endpoint pair.
        for (const phase of ['delete', 'write'] as const) {
          for (const { field, delta, unbound } of fieldDeltas) {
            const phaseDelta =
              phase === 'delete'
                ? { ...delta, create: undefined, update: undefined }
                : { ...delta, delete: undefined };
            if (
              (phaseDelta.create?.length ?? 0) === 0 &&
              (phaseDelta.update?.length ?? 0) === 0 &&
              (phaseDelta.delete?.length ?? 0) === 0
            ) {
              continue;
            }
            await applyRelationFieldDelta(tx, {
              workspace,
              ownerEntityId: oldRow.id,
              ownerSchema: schema,
              field,
              delta: phaseDelta,
              authCtx,
              actor,
              unbound,
              skipTypedRelationCardinalityValidation: true
            });
          }
        }
      }

      const row = await updateEntityWithAudit(tx, {
        workspace,
        entityId: oldRow.id,
        previous: oldRow,
        actor,
        auditMetadata,
        next: {
          slug: payload.slug,
          namespace: payload.namespace,
          name: payload.name,
          description: payload.description,
          owner,
          lifecycle,
          target_lifecycle,
          target_lifecycle_date,
          tags: payload.tags,
          links: payload.links,
          schema_id: payload.schemaId,
          data: normalizedFields,
          project_id: payload.projectId,
          updated_at: timestamp,
          completeness: computeEntityCompleteness(
            { description: payload.description, owner, lifecycle, data: normalizedFields },
            schema
          ),
          ...(nextGeneratedMetadata !== undefined
            ? { generated_metadata: nextGeneratedMetadata }
            : {})
        },
        versionKind: versionOptions?.versionKind,
        appliedCaseRevisionId: versionOptions?.appliedCaseRevisionId,
        expectedVersion
      });

      httpAssert.present(
        row,
        expectedVersion === undefined
          ? { status: 404, message: `Data record '${id}' not found` }
          : entityVersionConflict
      );
      const recalculatedAvailable = await recalculateEntityDerivedFields(tx, workspace);
      const recalculated = recalculatedAvailable
        ? ((await tx.catalog.getEntity(workspace, id)) ?? row)
        : row;
      const validation = await validateEntityGraph(tx, workspace, [id]);
      assertEntityGraphValid(validation);
      return addValidationResult(toApiEntity(recalculated, authCtx, schema), validation);
    });
  } catch (error) {
    return handleError(error, 'Failed to update data record');
  }
};

export const updateEntity = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  body: Record<string, unknown>,
  authCtx: AuthorizationContext | null,
  actor: EntityMutationActor,
  versionOptions?: {
    versionKind?: EntityVersionKind;
    appliedCaseRevisionId?: string | null;
    projectId?: string;
  }
): Promise<EntityRecord> =>
  updateEntityWithPayload(
    db,
    workspace,
    id,
    parseEntityMutationPayload(body),
    authCtx,
    actor,
    versionOptions
  );

const errorStatus = (error: unknown): number | undefined =>
  typeof error === 'object' && error !== null && 'status' in error
    ? Number((error as { status: unknown }).status)
    : undefined;

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Failed to update data record';

/**
 * Applies per-entity patches independently (one transaction each) so that a failing row never
 * blocks the others. Each patch is merged over the current record and then goes through the
 * regular update path, so permission, field-group, derived-field and validation rules are the
 * same as for a single update.
 */
export const batchUpdateEntities = async (
  db: DatabaseAdapter,
  workspace: string,
  patches: EntityBatchPatch[],
  authCtx: AuthorizationContext | null,
  actor: EntityMutationActor
): Promise<EntityBatchResult[]> => {
  const results: EntityBatchResult[] = [];
  for (const patch of patches) {
    const { id } = patch;
    try {
      const current = await db.catalog.getEntity(workspace, id);
      if (!current) {
        results.push({ id, status: 'invalid', message: `Data record '${id}' not found` });
        continue;
      }
      const currentVersion = current.version ?? 1;
      if (patch.version !== undefined && patch.version !== currentVersion) {
        results.push({
          id,
          status: 'conflict',
          message: entityVersionConflict.message
        });
        continue;
      }
      const schema = await db.catalog.getSchema(workspace, current.schema_id);
      if (schema && (await entityRequiresApproval(db, workspace, schema, current))) {
        results.push({
          id,
          status: 'approval-required',
          message: 'This entity requires an approved change proposal before it can be edited'
        });
        continue;
      }

      const { _relations, ...changes } = patch.changes;
      const body: Record<string, unknown> = {
        _schemaId: current.schema_id,
        _name: current.name,
        _slug: current.slug,
        _namespace: current.namespace,
        _description: current.description,
        _owner: current.owner,
        _lifecycle: current.lifecycle,
        _targetLifecycle: current.target_lifecycle,
        _targetLifecycleDate: current.target_lifecycle_date,
        _tags: current.tags,
        _links: current.links,
        _projectId: current.project_id,
        ...changes,
        ...(_relations !== undefined ? { _relations } : {})
      };
      const entity = await updateEntityWithPayload(
        db,
        workspace,
        id,
        parseEntityMutationPayload(body),
        authCtx,
        actor,
        { expectedVersion: currentVersion }
      );
      results.push({ id, status: 'applied', entity });
    } catch (error) {
      const status = errorStatus(error);
      results.push({
        id,
        status: status === 412 ? 'conflict' : status === 403 ? 'skipped' : 'invalid',
        message: errorMessage(error)
      });
    }
  }
  return results;
};

export const cloneEntity = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  authCtx: AuthorizationContext | null,
  actor: EntityMutationActor,
  projectId?: string | null
): Promise<EntityRecord> => {
  try {
    return await withCatalogMutationTransaction(db, async tx => {
      const source = await tx.catalog.getEntity(workspace, id);
      httpAssert.present(source, { status: 404, message: `Data record '${id}' not found` });
      const schema = await tx.catalog.getSchema(workspace, source.schema_id);
      httpAssert.present(schema, {
        status: 404,
        message: `Schema '${source.schema_id}' not found`
      });
      if (authCtx)
        requireEntityAction(
          authCtx,
          source,
          'create_child',
          'You do not have permission to clone this entity'
        );

      const normalizedData = normalizeEntityScalarFields({
        schemaFields: schema.fields,
        fields: source.data,
        supportedCurrencies: (await getSupportedCurrencyCodes(tx, workspace)) ?? undefined,
        enumDefinitions: await getWorkspaceEnumDefinitions(tx, workspace)
      });

      const takenSlugs = new Set(
        await tx.catalog.listEntitySlugs(workspace, source.schema_id, source.namespace)
      );
      let copyNumber = 1;
      let baseName = source.name ? `${source.name} (copy)` : source.slug;
      let baseSlug = slugify(baseName);
      while (takenSlugs.has(baseSlug)) {
        copyNumber++;
        baseName = `${source.name ?? source.slug} (copy ${copyNumber})`;
        baseSlug = slugify(baseName);
      }
      const timestamp = new Date();
      const publicId = await allocateEntityPublicId(tx, workspace, source.schema_id, timestamp);
      const row = await createEntityWithAudit(tx, {
        workspace,
        actor,
        entity: {
          id: randomUUID(),
          workspace,
          public_id: publicId,
          slug: baseSlug,
          namespace: source.namespace,
          name: baseName,
          description: source.description,
          owner: source.owner,
          lifecycle: source.lifecycle,
          target_lifecycle: source.target_lifecycle,
          target_lifecycle_date: source.target_lifecycle_date,
          tags: source.tags,
          links: source.links,
          schema_id: source.schema_id,
          data: normalizedData,
          project_id: projectId ?? source.project_id,
          created_at: timestamp,
          updated_at: timestamp,
          completeness: computeEntityCompleteness(
            {
              description: source.description,
              owner: source.owner,
              lifecycle: source.lifecycle,
              data: normalizedData
            },
            schema
          )
        }
      });

      const recalculatedAvailable = await recalculateEntityDerivedFields(tx, workspace, [row.id]);
      const recalculated = recalculatedAvailable
        ? ((await tx.catalog.getEntity(workspace, row.id)) ?? row)
        : row;
      const validation = await validateEntityGraph(tx, workspace, [row.id]);
      assertEntityGraphValid(validation);
      return addValidationResult(toApiEntity(recalculated, authCtx, schema), validation);
    });
  } catch (error) {
    return handleError(error, 'Failed to clone data record');
  }
};

export const deleteEntity = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  authCtx: AuthorizationContext | null,
  actor: EntityMutationActor
): Promise<{ success: boolean; message: string }> => {
  try {
    return await db.core.transaction(async tx => {
      const row = await tx.catalog.getEntity(workspace, id, { forUpdate: true });
      httpAssert.present(row, { status: 404, message: `Data record '${id}' not found` });
      if (authCtx)
        requireEntityAction(
          authCtx,
          row,
          'admin_entity',
          'You do not have permission to delete this entity'
        );

      const watcherUserIds = await tx.watch.listWatcherUserIds(workspace, row.id);
      await tx.catalog.deleteEntity(workspace, row.id);
      await tx.integrationSync.markEntityRecordsOrphaned(workspace, row.id);
      await recalculateEntityDerivedFields(tx, workspace);

      const existingVersions = await tx.catalog.listEntityVersions(workspace, row.id);
      const nextVersionNumber =
        existingVersions.reduce((max, v) => Math.max(max, v.version_number), 0) + 1;
      await tx.catalog.createEntityVersion({
        id: randomUUID(),
        workspace,
        record_id: row.id,
        version_number: nextVersionNumber,
        kind: 'deleted',
        commit_message: null,
        created_at: new Date(),
        created_by: actor.id,
        state: entityToBaseState(row),
        applied_case_revision_id: null
      });

      await logAudit(tx, {
        workspace,
        userId: actor.id,
        userDisplayName: actor.displayName,
        watcherUserIds,
        operation: 'delete',
        entityType: 'entity',
        entityId: row.id,
        entityName: row.name,
        entitySlug: row.slug,
        schemaId: row.schema_id,
        changes: { old: flattenEntityAuditFields(row) }
      });

      return { success: true, message: `Data record '${id}' deleted` };
    });
  } catch (error) {
    return handleError(error, 'Failed to delete data record');
  }
};
