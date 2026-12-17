import { upsertRelationApprovalPolicy } from '../governance/schemaGovernancePolicy';
import { upsertGovernanceConfigClaimingScope } from '../governance/governanceScope';
import { randomUUID } from 'node:crypto';
import {
  dashboardKeyFromName,
  isValidDashboardKey,
  uniqueDashboardKey
} from '../dashboard/dashboardKey';
import { getWorkspaceCapabilityDefinition } from '@arch-register/api-types/integrationCatalog';
import type {
  DatabaseAdapter,
  ContentNodeDbUpsert,
  EntityDbCreate,
  SchemaDbCreate
} from '../../db/database';
import type { StorageAdapter } from '../../storage/storage';
import { decodeRefs } from '../../types';

import type {
  WorkspaceAuthorizationContext,
  WorkspaceCapability
} from '@arch-register/permissions';
import { workspaceCapabilitySchema } from '@arch-register/api-types/common';
import { formatPublicId } from '../../utils/publicIds';
import { httpAssert } from '../../utils/httpAssert';

import { entityRequiresApproval } from '../catalog/entityChangeOperations';
import { computeEntityCompleteness } from '../../utils/completeness';
import { isReferenceOrContainmentField } from '@arch-register/api-types/schemaContract';
import type {
  ExportConfig,
  ExportSchema,
  ExportRelationSchema,
  ExportEntity,
  ExportRelation,
  ExportProject,
  ExportContentNode,
  IdMapping,
  ExportDocumentData,
  ExportSharedFieldGroup,
  ExportApplicationData,
  ExportDashboard
} from './exportTypes';
import type { DashboardWidget } from '@arch-register/api-types/dashboardContract';
import { resolveTemplateDashboardWidgets } from '../catalog/schemaTemplates';
import { mergeImportedFieldData } from '../auth/fieldGroupAccessControl';
import { DOCUMENT_STATUS_CASE_KIND } from '../document/documentWorkflowOperations';
import { encodeCaseSubkind } from '../governance/governanceCaseSubkind';
import {
  assertRelationEndpointPairUniqueness,
  listDuplicateRelationEndpointPairs,
  assertTypedRelationCardinality,
  relationToBaseState,
  validateRelationEndpoints
} from '../catalog/relationHelpers';
import type { RelationDbResult } from '../catalog/db/relationDatabase';
import { RELATION_AUTOSAVE_KEEP_COUNT } from '../catalog/relationMutations';
import { requireTypedRelationEdit } from '../catalog/relationAccessControl';
import { listAllRelations } from '../catalog/relationOperations';
import {
  assertResolvedFieldGroupReferences,
  normalizeSchemaCategory
} from '../catalog/schemaHelpers';
import { normalizeEntityScalarFields } from '../catalog/entityScalarValues';
import { getWorkspaceEnumDefinitions } from '../catalog/enumOptions';
import { validateDerivedFieldGroupAccess } from '../derived/derivedFields';
import { throwRelationConstraintError } from '../catalog/relationConstraintErrors';
import { coordinateContentWrite } from '../project/contentWriteCoordinator';
import type { WorkspaceCapabilityBindings } from '@arch-register/api-types/workspaceCapabilityContract';
import {
  entityDrawerConfigurationSchema,
  mergeEntityDrawerProfiles,
  remapEntityDrawerProfiles,
  resolveEntityDrawerConfiguration,
  type EntityDrawerConfiguration
} from '@arch-register/api-types/entityDrawerConfiguration';
import {
  generateSchemaKeyPrefix,
  remapDocumentLinks,
  remapDocumentMetadataValues,
  remapGovernanceConfigTeams,
  resolveMappedId,
  resolveMappedIdOrNull,
  resolveStorageScope,
  writesContentNode
} from './workspaceRemapping';

type ImportResolution = { action: string; new_name?: string };

const toWorkspaceCapabilities = (capabilities: string[]): WorkspaceCapability[] => {
  const parsed = workspaceCapabilitySchema.array().safeParse(capabilities);
  if (!parsed.success) {
    httpAssert.true(false, {
      status: 400,
      message: 'Import contains an unknown workspace capability'
    });
    throw new Error('Unreachable invalid workspace capability import');
  }
  return parsed.data;
};

const hasSkipResolution = (resolutions: Record<string, ImportResolution>, id: string) =>
  resolutions[id]?.action === 'skip';

// Import bundles carry the category as a free-text name (for portability across workspaces);
// resolve it to a workspace_category row, creating one if none matches yet. Cached per import run
// to avoid creating duplicate rows when many schemas/relation schemas share the same category name.
const resolveCategoryId = async (
  db: DatabaseAdapter,
  workspace: string,
  cache: Map<string, string>,
  rawName: string | null
): Promise<string | null> => {
  if (!rawName) return null;
  const key = rawName.toLowerCase();
  const cached = cache.get(key);
  if (cached) return cached;
  const existing = await db.catalog.getCategoryByName(workspace, rawName);
  if (existing) {
    cache.set(key, existing.id);
    return existing.id;
  }
  const now = new Date();
  const created = await db.catalog.createCategory({
    id: randomUUID(),
    workspace,
    name: rawName,
    created_at: now,
    updated_at: now
  });
  cache.set(key, created.id);
  return created.id;
};

const importSharedFieldGroups = async (
  db: DatabaseAdapter,
  workspace: string,
  sources: Array<{ shared_field_groups?: ExportSharedFieldGroup[] }>,
  preserveIds: boolean,
  idMapping: IdMapping
) => {
  const now = new Date();
  const sourceSharedGroups = new Map<string, ExportSharedFieldGroup>();
  for (const source of sources) {
    for (const group of source.shared_field_groups ?? []) {
      if (!sourceSharedGroups.has(group.id)) sourceSharedGroups.set(group.id, group);
    }
  }
  if (sourceSharedGroups.size === 0) return;

  const existingSharedGroups = await db.catalog.listSharedFieldGroups(workspace);
  const existingSharedGroupsById = new Map(existingSharedGroups.map(group => [group.id, group]));
  const existingSharedGroupsByName = new Map(
    existingSharedGroups.map(group => [group.name.toLowerCase(), group])
  );
  for (const group of sourceSharedGroups.values()) {
    const existing = preserveIds
      ? (existingSharedGroupsById.get(group.id) ??
        existingSharedGroupsByName.get(group.name.toLowerCase()))
      : existingSharedGroupsByName.get(group.name.toLowerCase());
    if (!idMapping.shared_field_groups.has(group.id)) {
      idMapping.shared_field_groups.set(
        group.id,
        existing?.id ?? (preserveIds ? group.id : randomUUID())
      );
    }
  }
  for (const group of sourceSharedGroups.values()) {
    const nextId = idMapping.shared_field_groups.get(group.id)!;
    const existing =
      existingSharedGroupsById.get(nextId) ??
      existingSharedGroupsByName.get(group.name.toLowerCase());
    const input = {
      id: nextId,
      workspace,
      name: group.name,
      description: group.description,
      fields: group.fields,
      sort_order: group.sort_order,
      created_at: existing?.created_at ?? now,
      updated_at: now
    };
    if (existing) {
      await db.catalog.updateSharedFieldGroup(workspace, existing.id, {
        name: input.name,
        description: input.description,
        fields: input.fields,
        sort_order: input.sort_order,
        updated_at: input.updated_at
      });
    } else {
      await db.catalog.createSharedFieldGroup(input);
    }
  }
};

export const importConfig = async (
  db: DatabaseAdapter,
  workspace: string,
  config: ExportConfig,
  preserveIds: boolean,
  resolutions: Record<string, ImportResolution>,
  idMapping: IdMapping
): Promise<{
  lifecycle_states: number;
  teams: number;
  roles: number;
  capability_configurations: number;
}> => {
  const now = new Date();
  const [existingLifecycleStates, existingTeams] = await Promise.all([
    db.workspace.listLifecycleStates(workspace),
    db.workspace.listTeams(workspace)
  ]);

  // The replace* methods delete everything that is not in the list, so we pass the full
  // intended set: all existing rows (skip/merge leave them untouched) with explicit overwrites
  // applied, plus newly created rows.
  const lifecycleStates = [...existingLifecycleStates];
  let lifecycleCount = 0;
  for (const state of config.lifecycle_states) {
    if (hasSkipResolution(resolutions, state.id) || resolutions[state.id]?.action === 'merge')
      continue;
    const nextId =
      idMapping.lifecycle_states.get(state.id) ?? (preserveIds ? state.id : randomUUID());
    idMapping.lifecycle_states.set(state.id, nextId);
    const index = lifecycleStates.findIndex(s => s.id === nextId);
    const existing = index >= 0 ? lifecycleStates[index] : undefined;
    const row = {
      ...existing,
      id: nextId,
      workspace,
      label: state.label,
      color: state.color,
      sort_order: state.sort_order,
      created_at: existing?.created_at ?? now
    };
    if (index >= 0) lifecycleStates[index] = row;
    else lifecycleStates.push(row);
    lifecycleCount++;
  }

  const teams = [...existingTeams];
  let teamCount = 0;
  for (const team of config.teams) {
    if (hasSkipResolution(resolutions, team.id) || resolutions[team.id]?.action === 'merge')
      continue;
    const nextId = idMapping.teams.get(team.id) ?? (preserveIds ? team.id : randomUUID());
    idMapping.teams.set(team.id, nextId);
    const index = teams.findIndex(t => t.id === nextId);
    const existing = index >= 0 ? teams[index] : undefined;
    const row = {
      ...existing,
      id: nextId,
      workspace,
      name: team.name,
      sort_order: team.sort_order,
      color: team.color,
      description: team.description,
      created_at: existing?.created_at ?? now
    };
    if (index >= 0) teams[index] = row;
    else teams.push(row);
    teamCount++;
  }

  if (lifecycleCount > 0) {
    await db.workspace.replaceLifecycleStates(workspace, lifecycleStates);
  }

  if (teamCount > 0) {
    await db.workspace.replaceTeams(workspace, teams);
  }

  let roleCount = 0;
  const existingRoles = await db.workspace.listCustomWorkspaceRoles(workspace);
  const existingRolesById = new Map(existingRoles.map(role => [role.id, role]));

  for (const role of config.roles) {
    if (hasSkipResolution(resolutions, role.id)) continue;

    const nextId = preserveIds ? role.id : randomUUID();
    const capabilities = toWorkspaceCapabilities(role.capabilities);
    const existing = existingRolesById.get(nextId);

    if (existing) {
      await db.workspace.updateCustomWorkspaceRole(workspace, nextId, {
        name: role.name,
        description: role.description,
        tone: role.tone,
        builtin: false,
        capabilities,
        updated_at: now
      });
    } else {
      await db.workspace.createCustomWorkspaceRole({
        id: nextId,
        workspace,
        name: role.name,
        description: role.description,
        tone: role.tone,
        builtin: false,
        capabilities,
        created_at: now,
        updated_at: now
      });
    }
    roleCount++;
  }

  return {
    lifecycle_states: lifecycleCount,
    teams: teamCount,
    roles: roleCount,
    capability_configurations: 0
  };
};

export const importEntityDrawerConfiguration = async (
  db: DatabaseAdapter,
  workspace: string,
  configuration: EntityDrawerConfiguration,
  preserveIds: boolean,
  idMapping: IdMapping
): Promise<{ profiles: number; warnings: string[] }> => {
  const warnings: string[] = [];
  const schemaIdMap = new Map(idMapping.schemas);

  for (const sourceSchemaId of Object.keys(configuration.profiles)) {
    if (schemaIdMap.has(sourceSchemaId) || !preserveIds) continue;
    if (await db.catalog.getSchema(workspace, sourceSchemaId)) {
      schemaIdMap.set(sourceSchemaId, sourceSchemaId);
    }
  }

  const remappedProfiles = remapEntityDrawerProfiles(configuration.profiles, schemaIdMap);
  for (const sourceSchemaId of Object.keys(configuration.profiles)) {
    if (schemaIdMap.has(sourceSchemaId)) continue;
    warnings.push(
      `Drawer profile for schema '${sourceSchemaId}' was skipped because the schema is not present in the import target.`
    );
  }
  if (Object.keys(remappedProfiles).length === 0) return { profiles: 0, warnings };

  const existingRow = await db.workspace.getWorkspaceEntityDrawerConfiguration(workspace);
  const existingParsed = entityDrawerConfigurationSchema.safeParse(existingRow?.configuration);
  if (existingRow && !existingParsed.success) {
    warnings.push(
      'Existing entity drawer configuration is invalid; imported profiles were skipped.'
    );
    return { profiles: 0, warnings };
  }

  const existingProfiles = existingParsed.success ? existingParsed.data.profiles : {};
  const profilesToAdd = Object.fromEntries(
    Object.entries(remappedProfiles).filter(([schemaId]) => {
      if (!existingProfiles[schemaId]) return true;
      warnings.push(
        `Drawer profile for schema '${schemaId}' was skipped because the destination has a custom profile.`
      );
      return false;
    })
  );
  if (Object.keys(profilesToAdd).length === 0) return { profiles: 0, warnings };

  const [schemas, relationSchemas, capabilityConfigurations] = await Promise.all([
    db.catalog.listSchemas(workspace),
    db.relation.listRelationSchemas(workspace),
    db.workspace.listWorkspaceCapabilityConfigurations(workspace)
  ]);
  const drawerRelationSchemas = relationSchemas.map(relationSchema => ({
    id: relationSchema.id,
    in: { schemaIds: relationSchema.in_schema_ids },
    out: { schemaIds: relationSchema.out_schema_ids }
  }));
  const resolved = resolveEntityDrawerConfiguration(
    { version: 1, profiles: profilesToAdd },
    schemas,
    capabilityConfigurations,
    drawerRelationSchemas
  );
  warnings.push(
    ...resolved.diagnostics.map(diagnostic => `Drawer profile diagnostic: ${diagnostic.message}`)
  );

  await db.workspace.upsertWorkspaceEntityDrawerConfiguration({
    workspace,
    configuration: {
      version: 1,
      profiles: mergeEntityDrawerProfiles(existingProfiles, profilesToAdd)
    },
    created_at: existingRow?.created_at ?? new Date(),
    updated_at: new Date()
  });
  return { profiles: Object.keys(profilesToAdd).length, warnings };
};

export const importWorkspaceCapabilityConfigurations = async (
  db: DatabaseAdapter,
  workspace: string,
  configurations: NonNullable<ExportConfig['capability_configurations']>,
  preserveIds: boolean,
  resolutions: Record<string, ImportResolution>,
  idMapping: IdMapping
) => {
  let imported = 0;
  for (const configuration of configurations) {
    if (hasSkipResolution(resolutions, configuration.id)) continue;
    // Exports from before bindings were removed for dashboard apps may carry configurations for
    // capabilities that no longer exist; they have no effect, so they are ignored.
    if (!getWorkspaceCapabilityDefinition(configuration.type)) continue;

    const bindings = Object.fromEntries(
      await Promise.all(
        Object.entries(configuration.bindings).map(async ([bindingId, binding]) => {
          let targetId =
            binding.target.kind === 'entity_schema'
              ? idMapping.schemas.get(binding.target.id)
              : binding.target.kind === 'relation_schema'
                ? idMapping.relation_schemas.get(binding.target.id)
                : idMapping.document_types?.get(binding.target.id);
          if (!targetId && preserveIds) {
            const existingTarget =
              binding.target.kind === 'entity_schema'
                ? await db.catalog.getSchema(workspace, binding.target.id)
                : binding.target.kind === 'relation_schema'
                  ? await db.relation.getRelationSchema(workspace, binding.target.id)
                  : await db.document.getDocumentType(workspace, binding.target.id);
            if (existingTarget) targetId = binding.target.id;
          }
          httpAssert.present(targetId, {
            status: 400,
            message: `Capability configuration '${configuration.type}' references ${binding.target.kind} '${binding.target.id}', which is not present in the import target.`
          });
          return [
            bindingId,
            {
              ...binding,
              target: {
                ...binding.target,
                ...(targetId ? { id: targetId } : {})
              }
            }
          ];
        })
      )
    ) as WorkspaceCapabilityBindings;
    const existing = await db.workspace.getWorkspaceCapabilityConfiguration(
      workspace,
      configuration.type
    );
    const now = new Date();
    const importedId = preserveIds ? configuration.id : randomUUID();
    await db.workspace.upsertWorkspaceCapabilityConfiguration({
      id: existing?.id ?? importedId,
      workspace,
      type: configuration.type,
      bindings,
      created_at: existing?.created_at ?? now,
      updated_at: now
    });
    imported++;
  }
  return imported;
};

/** This schema plus the other schemas that share its workflow (source ids remapped, skipped ones dropped). */
const sharedWorkflowSubkinds = (
  nextId: string,
  sharedWith: string[] | undefined,
  mapping: Map<string, string>
) => [
  encodeCaseSubkind(nextId),
  ...(sharedWith ?? []).flatMap(sourceId => {
    const mapped = mapping.get(sourceId);
    return mapped ? [encodeCaseSubkind(mapped)] : [];
  })
];

export const importSchemas = async (
  db: DatabaseAdapter,
  workspace: string,
  schemas: ExportSchema[],
  preserveIds: boolean,
  resolutions: Record<string, ImportResolution>,
  idMapping: IdMapping
): Promise<{ created: number; updated: number }> => {
  const now = new Date();
  const categoryIdCache = new Map<string, string>();
  await importSharedFieldGroups(db, workspace, schemas, preserveIds, idMapping);
  const existingSchemas = await db.catalog.listSchemas(workspace);
  const existingSchemasById = new Map(existingSchemas.map(schema => [schema.id, schema]));
  const existingSchemasByName = new Map(
    existingSchemas.map(schema => [schema.name.toLowerCase(), schema])
  );

  for (const schema of schemas) {
    if (hasSkipResolution(resolutions, schema.id)) continue;
    if (resolutions[schema.id]?.action === 'merge') continue;
    if (idMapping.schemas.has(schema.id)) continue;
    const existing = preserveIds
      ? (existingSchemasById.get(schema.id) ?? existingSchemasByName.get(schema.name.toLowerCase()))
      : (existingSchemasByName.get(schema.name.toLowerCase()) ??
        existingSchemasById.get(schema.id));
    const nextId = existing?.id ?? (preserveIds ? schema.id : randomUUID());
    idMapping.schemas.set(schema.id, nextId);
  }

  const mappedSchemas = schemas.flatMap(schema => {
    if (hasSkipResolution(resolutions, schema.id)) return [];
    const nextId = idMapping.schemas.get(schema.id) ?? schema.id;
    return [{ schema, nextId }];
  });

  let created = 0;
  let updated = 0;

  for (const { schema, nextId } of mappedSchemas) {
    const existing =
      existingSchemasById.get(nextId) ?? existingSchemasByName.get(schema.name.toLowerCase());
    const fields = schema.fields.map(field => {
      const withGroup =
        field.groupId && idMapping.shared_field_groups.has(field.groupId)
          ? { ...field, groupId: idMapping.shared_field_groups.get(field.groupId) }
          : field;
      if (isReferenceOrContainmentField(withGroup)) {
        return {
          ...withGroup,
          schemaId: resolveMappedId(idMapping.schemas, withGroup.schemaId)
        };
      }
      return withGroup;
    });
    const fieldById = new Map(fields.map(field => [field.id, field]));
    const templates = (schema.templates ?? []).map(template => {
      const templateFields: typeof template.values.fields = {};
      for (const [fieldId, value] of Object.entries(template.values.fields)) {
        const field = fieldById.get(fieldId);
        if (field !== undefined && isReferenceOrContainmentField(field)) {
          const remapped =
            Array.isArray(value) && value.every((item): item is string => typeof item === 'string')
              ? value.flatMap(id => idMapping.entities.get(id) ?? [])
              : [];
          if (remapped.length > 0) templateFields[fieldId] = remapped;
        } else {
          templateFields[fieldId] = value;
        }
      }
      const owner = template.values.owner
        ? (resolveMappedIdOrNull(idMapping.teams, template.values.owner) ?? undefined)
        : undefined;
      const lifecycle = template.values.lifecycle
        ? (resolveMappedIdOrNull(idMapping.lifecycle_states, template.values.lifecycle) ??
          undefined)
        : undefined;
      return {
        ...template,
        values: { ...template.values, fields: templateFields, owner, lifecycle }
      };
    });

    const input: SchemaDbCreate = {
      id: nextId,
      workspace,
      name: schema.name,
      category_id:
        schema.category !== undefined
          ? await resolveCategoryId(
              db,
              workspace,
              categoryIdCache,
              normalizeSchemaCategory(schema.category)
            )
          : (existing?.category_id ?? null),
      description: existing?.description ?? '',
      fields,
      groups: (schema.groups ?? []).map(group => ({
        ...group,
        id: resolveMappedId(idMapping.shared_field_groups, group.id),
        accessControl: group.accessControl
          ? { teamIds: group.accessControl.teamIds.map(id => resolveMappedId(idMapping.teams, id)) }
          : undefined
      })),
      shared_field_group_links: (schema.shared_field_group_links ?? []).map(link => ({
        ...link,
        groupId: resolveMappedId(idMapping.shared_field_groups, link.groupId),
        teamIds: link.teamIds?.map(id => resolveMappedId(idMapping.teams, id))
      })),
      templates,
      color: schema.color,
      icon: schema.icon,
      default_owner: resolveMappedId(idMapping.teams, schema.default_owner),
      key_prefix: existing?.key_prefix ?? generateSchemaKeyPrefix(nextId),
      created_at: existing?.created_at ?? now,
      updated_at: now
    };

    assertResolvedFieldGroupReferences(input.fields, input.groups ?? []);
    validateDerivedFieldGroupAccess(input.fields, input.groups ?? []);

    if (existing) {
      const previousKeyPrefix = existing.key_prefix;
      const row = await db.catalog.updateSchema(workspace, nextId, {
        name: input.name,
        category_id: input.category_id,
        description: input.description,
        fields: input.fields,
        templates: input.templates,
        groups: input.groups,
        shared_field_group_links: input.shared_field_group_links,
        color: input.color,
        icon: input.icon,
        default_owner: input.default_owner,
        key_prefix: input.key_prefix,
        updated_at: now
      });
      if (row?.key_prefix && row.key_prefix !== previousKeyPrefix) {
        if (previousKeyPrefix) {
          await db.workspace.updatePublicIdPrefix(
            previousKeyPrefix,
            row.key_prefix,
            'schema',
            row.id,
            now
          );
        } else {
          await db.workspace.registerPublicIdPrefix(row.key_prefix, 'schema', row.id, now);
        }
      } else if (previousKeyPrefix && !row?.key_prefix) {
        await db.workspace.deletePublicIdPrefix(previousKeyPrefix);
      }
      updated++;
    } else {
      await db.catalog.createSchema(input);
      if (input.key_prefix) {
        await db.workspace.registerPublicIdPrefix(input.key_prefix, 'schema', nextId, now);
      }
      created++;
    }
    for (const config of schema.governance_configs ?? []) {
      await upsertGovernanceConfigClaimingScope(db, {
        workspace,
        case_kind: config.case_kind,
        case_subkinds: sharedWorkflowSubkinds(nextId, config.shared_with, idMapping.schemas),
        name: config.name,
        description: config.description,
        enabled: config.enabled,
        config: remapGovernanceConfigTeams(config.config, idMapping.teams),
        updated_at: now,
        updated_by: null
      });
    }
  }

  return { created, updated };
};

export const importRelationSchemas = async (
  db: DatabaseAdapter,
  workspace: string,
  relationSchemas: ExportRelationSchema[],
  preserveIds: boolean,
  resolutions: Record<string, ImportResolution>,
  idMapping: IdMapping
): Promise<{ created: number; updated: number }> => {
  const now = new Date();
  const categoryIdCache = new Map<string, string>();
  await importSharedFieldGroups(db, workspace, relationSchemas, preserveIds, idMapping);
  const existingSchemas = await db.relation.listRelationSchemas(workspace);
  const existingById = new Map(existingSchemas.map(schema => [schema.id, schema]));
  const existingByName = new Map(
    existingSchemas.map(schema => [schema.name.toLowerCase(), schema])
  );
  let created = 0;
  let updated = 0;

  for (const source of relationSchemas) {
    if (hasSkipResolution(resolutions, source.id)) continue;
    if (resolutions[source.id]?.action === 'merge') continue;

    const existing =
      existingById.get(resolveMappedId(idMapping.relation_schemas, source.id)) ??
      existingByName.get(source.name.toLowerCase());
    const nextId =
      resolveMappedIdOrNull(idMapping.relation_schemas, source.id) ??
      existing?.id ??
      (preserveIds ? source.id : randomUUID());
    idMapping.relation_schemas.set(source.id, nextId);

    const fields = source.fields.map(field => {
      const withGroup =
        field.groupId && idMapping.shared_field_groups.has(field.groupId)
          ? { ...field, groupId: idMapping.shared_field_groups.get(field.groupId) }
          : field;
      if (withGroup.type !== 'entityRelation') return withGroup;
      return {
        ...withGroup,
        schemaId: resolveMappedId(idMapping.schemas, withGroup.schemaId)
      };
    });
    const input = {
      id: nextId,
      workspace,
      name: source.name,
      category_id:
        source.category !== undefined
          ? await resolveCategoryId(
              db,
              workspace,
              categoryIdCache,
              normalizeSchemaCategory(source.category)
            )
          : (existing?.category_id ?? null),
      description: source.description,
      in_schema_ids:
        source.in_schema_ids === 'any'
          ? ('any' as const)
          : source.in_schema_ids.map(id => resolveMappedId(idMapping.schemas, id)),
      out_schema_ids:
        source.out_schema_ids === 'any'
          ? ('any' as const)
          : source.out_schema_ids.map(id => resolveMappedId(idMapping.schemas, id)),
      in_label: source.in_label ?? null,
      out_label: source.out_label ?? null,
      fields,
      groups: (source.groups ?? []).map(group => ({
        ...group,
        id: resolveMappedId(idMapping.shared_field_groups, group.id),
        accessControl: group.accessControl
          ? { teamIds: group.accessControl.teamIds.map(id => resolveMappedId(idMapping.teams, id)) }
          : undefined
      })),
      shared_field_group_links: (source.shared_field_group_links ?? []).map(link => ({
        ...link,
        groupId: resolveMappedId(idMapping.shared_field_groups, link.groupId),
        teamIds: link.teamIds?.map(id => resolveMappedId(idMapping.teams, id))
      })),
      color: source.color,
      icon: source.icon,
      unique_endpoint_pair: source.unique_endpoint_pair ?? false,
      version: source.version ?? 1,
      created_at: existing?.created_at ?? now,
      updated_at: now
    };

    assertResolvedFieldGroupReferences(input.fields, input.groups);

    if (existing) {
      await db.relation.lockRelationSchemaForConstraintMutation?.(workspace, nextId);
      if (input.unique_endpoint_pair && !existing.unique_endpoint_pair) {
        const duplicatePairs = await listDuplicateRelationEndpointPairs(db, workspace, nextId);
        if (duplicatePairs.length > 0) {
          throwRelationConstraintError(
            duplicatePairs.map(pair => ({
              kind: 'endpoint_pair_unique' as const,
              relation_schema_id: nextId,
              in_entity_id: pair.in_entity_id,
              out_entity_id: pair.out_entity_id,
              existing_count: pair.relation_count,
              projected_count: pair.relation_count
            }))
          );
        }
      }
      await db.relation.updateRelationSchema(workspace, nextId, {
        name: input.name,
        category_id: input.category_id,
        description: input.description,
        in_schema_ids: input.in_schema_ids,
        out_schema_ids: input.out_schema_ids,
        in_label: input.in_label,
        out_label: input.out_label,
        fields: input.fields,
        groups: input.groups,
        shared_field_group_links: input.shared_field_group_links,
        color: input.color,
        icon: input.icon,
        unique_endpoint_pair: input.unique_endpoint_pair,
        version: input.version,
        updated_at: input.updated_at
      });
      await db.relation.setRelationEndpointPairKeys?.(
        workspace,
        nextId,
        input.unique_endpoint_pair === true
      );
      updated++;
    } else {
      await db.relation.createRelationSchema(input);
      created++;
    }
    await upsertRelationApprovalPolicy(
      db,
      workspace,
      nextId,
      source.relation_approval_policy ?? 'disabled',
      now,
      null
    );
    for (const config of source.governance_configs ?? []) {
      await upsertGovernanceConfigClaimingScope(db, {
        workspace,
        case_kind: config.case_kind,
        case_subkinds: sharedWorkflowSubkinds(
          nextId,
          config.shared_with,
          idMapping.relation_schemas
        ),
        name: config.name,
        description: config.description,
        enabled: config.enabled,
        config: remapGovernanceConfigTeams(config.config, idMapping.teams),
        updated_at: now,
        updated_by: null
      });
    }
  }

  return { created, updated };
};

export const importEntities = async (
  db: DatabaseAdapter,
  authCtx: WorkspaceAuthorizationContext,
  workspace: string,
  entities: ExportEntity[],
  preserveIds: boolean,
  resolutions: Record<string, ImportResolution>,
  idMapping: IdMapping
): Promise<{ created: number; updated: number; skipped: number; warnings: string[] }> => {
  const warnings: string[] = [];
  const now = new Date();
  const currencyConfig = await db.workspace?.getSupportedCurrencies?.(workspace);
  const enumDefinitions = await getWorkspaceEnumDefinitions(db, workspace);
  const supportedCurrencies = currencyConfig
    ? new Set(currencyConfig.currencies.map(currency => currency.code))
    : undefined;
  const existingEntities = new Map(
    (await db.catalog.listEntities(workspace)).map(entity => [entity.id, entity])
  );
  const usedPublicIds = new Set(
    [...existingEntities.values()]
      .map(entity => entity.public_id)
      .filter((publicId): publicId is string => publicId != null)
  );
  const mappedEntities = entities.flatMap(entity => {
    if (hasSkipResolution(resolutions, entity.id) || resolutions[entity.id]?.action === 'merge')
      return [];
    const nextId = idMapping.entities.get(entity.id) ?? (preserveIds ? entity.id : randomUUID());
    idMapping.entities.set(entity.id, nextId);
    return [{ entity, nextId }];
  });
  // Archive IDs refer to the source workspace, so every link must resolve to a destination record
  const entityIds = new Set([
    ...existingEntities.keys(),
    ...mappedEntities.map(({ nextId }) => nextId)
  ]);
  const projectIds = new Set(
    (await db.project.projects.listProjects(workspace)).map(project => project.id)
  );

  let created = 0;
  let updated = 0;
  const skipped = 0;
  const schemasById = new Map<
    string,
    NonNullable<Awaited<ReturnType<typeof db.catalog.getSchema>>>
  >();
  const normalizedDataByEntityId = new Map<string, Record<string, unknown>>();

  const remapEntityLinks = (entity: ExportEntity, schema: { fields: SchemaDbCreate['fields'] }) => {
    const data = { ...entity.data };
    for (const field of schema.fields.filter(isReferenceOrContainmentField)) {
      if (!Object.hasOwn(data, field.id)) continue;
      const targets = decodeRefs(data[field.id]).map(id => resolveMappedId(idMapping.entities, id));
      const resolved = targets.filter(id => entityIds.has(id));
      if (resolved.length < targets.length) {
        warnings.push(
          `Entity '${entity.name}': links in field '${field.name}' to entities that were not imported were removed`
        );
      }
      data[field.id] = [...new Set(resolved)];
    }
    return data;
  };

  for (const { entity, nextId } of mappedEntities) {
    const existing = existingEntities.get(nextId);
    const schemaId = resolveMappedId(idMapping.schemas, entity.schema_id);
    const schema = await db.catalog.getSchema(workspace, schemaId);
    httpAssert.present(schema, {
      status: 409,
      message: `Schema '${schemaId}' is unavailable while importing entity '${entity.id}'`
    });
    schemasById.set(schema.id, schema);
    const normalizedData = mergeImportedFieldData(
      authCtx,
      schema,
      existing?.data,
      normalizeEntityScalarFields({
        schemaFields: schema.fields,
        fields: remapEntityLinks(entity, schema),
        supportedCurrencies,
        enumDefinitions,
        previousFields: existing?.data
      }),
      'You do not have permission to import one or more restricted fields on this entity'
    );
    normalizedDataByEntityId.set(nextId, normalizedData);
    if (!existing) continue;
    if (schema && (await entityRequiresApproval(db, workspace, schema, existing))) {
      throw new Error(
        `Entity ${existing.id} requires an approved change proposal before it can be imported`
      );
    }
  }

  for (const { entity, nextId } of mappedEntities) {
    const existing = existingEntities.get(nextId);
    const schemaId = resolveMappedId(idMapping.schemas, entity.schema_id);
    const schema = schemasById.get(schemaId)!;
    const normalizedData = normalizedDataByEntityId.get(nextId) ?? entity.data;
    let publicId = preserveIds ? (entity.public_id ?? nextId) : null;
    if (!publicId || usedPublicIds.has(publicId)) {
      do {
        publicId = formatPublicId(
          schema.key_prefix,
          await db.workspace.allocatePublicId(schema.key_prefix, now)
        );
      } while (usedPublicIds.has(publicId));
    }
    usedPublicIds.add(publicId);
    const mappedOwner = resolveMappedIdOrNull(idMapping.teams, entity.owner);
    const mappedLifecycle = resolveMappedIdOrNull(idMapping.lifecycle_states, entity.lifecycle);
    const completeness = schema
      ? computeEntityCompleteness(
          {
            description: entity.description,
            owner: mappedOwner,
            lifecycle: mappedLifecycle,
            data: normalizedData
          },
          schema
        )
      : 0;
    let projectId = resolveMappedId(idMapping.projects, entity.project_id);
    if (projectId != null && !projectIds.has(projectId)) {
      projectId = existing?.project_id ?? null;
      warnings.push(
        `Entity '${entity.name}': its project was not imported, so the project association was not applied`
      );
    }
    const input: EntityDbCreate = {
      id: nextId,
      workspace,
      public_id: publicId,
      schema_id: schemaId,
      name: entity.name,
      slug: entity.slug,
      namespace: entity.namespace,
      description: entity.description,
      owner: mappedOwner,
      lifecycle: mappedLifecycle,
      target_lifecycle: resolveMappedIdOrNull(idMapping.lifecycle_states, entity.target_lifecycle),
      target_lifecycle_date: entity.target_lifecycle_date,
      tags: entity.tags,
      links: entity.links,
      data: normalizedData,
      project_id: projectId,
      created_at: existing?.created_at ?? now,
      updated_at: now,
      completeness
    };

    if (existing) {
      await db.catalog.updateEntity(workspace, nextId, {
        name: input.name,
        slug: input.slug,
        namespace: input.namespace,
        description: input.description,
        schema_id: input.schema_id,
        owner: input.owner,
        lifecycle: input.lifecycle,
        target_lifecycle: input.target_lifecycle,
        target_lifecycle_date: input.target_lifecycle_date,
        tags: input.tags,
        links: input.links,
        data: input.data,
        project_id: input.project_id,
        updated_at: now,
        completeness: input.completeness
      });
      updated++;
    } else {
      await db.catalog.createEntity(input);
      created++;
    }
  }

  return { created, updated, skipped, warnings };
};

const relationIdentity = (schemaId: string, inEntityId: string, outEntityId: string) =>
  `${schemaId}\u0000${inEntityId}\u0000${outEntityId}`;

type RelationIdentityRecord = {
  id: string;
  schema_id: string;
  in_entity_id: string;
  out_entity_id: string;
  data?: Record<string, unknown>;
  version?: number;
};

export const importRelations = async (
  db: DatabaseAdapter,
  authCtx: WorkspaceAuthorizationContext,
  workspace: string,
  relations: ExportRelation[],
  preserveIds: boolean,
  resolutions: Record<string, ImportResolution>,
  idMapping: IdMapping
): Promise<{ created: number; updated: number; skipped: number }> => {
  const now = new Date();
  const existingRelations = await listAllRelations(db, workspace, {});
  const existingById = new Map<string, RelationIdentityRecord>(
    existingRelations.map(relation => [relation.id, relation])
  );
  const existingByIdentity = new Map<string, RelationIdentityRecord>(
    existingRelations.map(relation => [
      relationIdentity(relation.schema_id, relation.in_entity_id, relation.out_entity_id),
      relation
    ])
  );
  const mappedRelations = relations.filter(
    relation =>
      !hasSkipResolution(resolutions, relation.id) && resolutions[relation.id]?.action !== 'merge'
  );

  let created = 0;
  let updated = 0;
  const skipped = relations.length - mappedRelations.length;

  const preparedRelations: Array<{
    existing: RelationIdentityRecord | undefined;
    input: Parameters<DatabaseAdapter['relation']['createRelation']>[0];
  }> = [];

  for (const relation of mappedRelations) {
    const nextId =
      idMapping.relations.get(relation.id) ?? (preserveIds ? relation.id : randomUUID());
    const schemaId = resolveMappedId(idMapping.relation_schemas, relation.schema_id);
    const schema = await db.relation.getRelationSchema(workspace, schemaId!);
    httpAssert.present(schema, {
      status: 409,
      message: `Relation schema '${relation.schema_id}' is unavailable while importing relation '${relation.id}'`
    });

    const [inEntity, outEntity] = await Promise.all([
      db.catalog.getEntity(workspace, resolveMappedId(idMapping.entities, relation.in_entity_id)),
      db.catalog.getEntity(workspace, resolveMappedId(idMapping.entities, relation.out_entity_id))
    ]);
    validateRelationEndpoints(schema, inEntity, outEntity);
    const [inSchema, outSchema] = await Promise.all([
      db.catalog.getSchema(workspace, inEntity!.schema_id),
      db.catalog.getSchema(workspace, outEntity!.schema_id)
    ]);
    requireTypedRelationEdit(
      authCtx,
      [
        { schema: inSchema, direction: 'in' },
        { schema: outSchema, direction: 'out' }
      ],
      schema.id
    );
    const mappedInEntityId = inEntity!.id;
    const mappedOutEntityId = outEntity!.id;
    const existing =
      existingById.get(nextId) ??
      existingByIdentity.get(relationIdentity(schema.id, mappedInEntityId, mappedOutEntityId));
    const endpointChanged =
      existing != null &&
      (existing.schema_id !== schema.id ||
        existing.in_entity_id !== mappedInEntityId ||
        existing.out_entity_id !== mappedOutEntityId);
    // Schema and endpoints are immutable. Replacements need a new ID because deleted records
    // retain their original ID and version history.
    const targetId = endpointChanged ? randomUUID() : (existing?.id ?? nextId);
    idMapping.relations.set(relation.id, targetId);
    const mergedData = mergeImportedFieldData(
      authCtx,
      schema,
      existing?.data,
      relation.data,
      'You do not have permission to import one or more restricted relation fields'
    );
    const createdAt = new Date(relation.created_at);
    const updatedAt = new Date(relation.updated_at);
    const input = {
      id: targetId,
      workspace,
      schema_id: schema.id,
      in_entity_id: mappedInEntityId,
      out_entity_id: mappedOutEntityId,
      data: mergedData,
      version: relation.version ?? 1,
      approval_policy_override: relation.approval_policy_override,
      created_at: Number.isNaN(createdAt.getTime()) ? now : createdAt,
      updated_at: Number.isNaN(updatedAt.getTime()) ? now : updatedAt
    };

    preparedRelations.push({ existing, input });
    // Keep identity resolution consistent for duplicate rows in the same import batch. The
    // original one-pass importer updated these indexes immediately after each write; doing the
    // same during preparation lets the cardinality check remain a separate preflight phase.
    if (endpointChanged) {
      existingById.delete(existing.id);
      const oldIdentity = relationIdentity(
        existing.schema_id,
        existing.in_entity_id,
        existing.out_entity_id
      );
      if (existingByIdentity.get(oldIdentity)?.id === existing.id) {
        existingByIdentity.delete(oldIdentity);
      }
    }
    const stored: RelationIdentityRecord = {
      id: input.id,
      schema_id: input.schema_id,
      in_entity_id: input.in_entity_id,
      out_entity_id: input.out_entity_id,
      data: input.data
    };
    existingById.set(stored.id, stored);
    existingByIdentity.set(
      relationIdentity(stored.schema_id, stored.in_entity_id, stored.out_entity_id),
      stored
    );
  }

  const cardinalityChanges = preparedRelations.flatMap(({ existing, input }) => {
    const endpointChanged =
      existing != null &&
      (existing.schema_id !== input.schema_id ||
        existing.in_entity_id !== input.in_entity_id ||
        existing.out_entity_id !== input.out_entity_id);
    if (endpointChanged) {
      return [
        {
          relationSchemaId: existing.schema_id,
          inEntityId: existing.in_entity_id,
          outEntityId: existing.out_entity_id,
          delta: -1,
          relationId: existing.id
        },
        {
          relationSchemaId: input.schema_id,
          inEntityId: input.in_entity_id,
          outEntityId: input.out_entity_id,
          delta: 1,
          relationId: input.id
        }
      ];
    }
    if (!existing) {
      return [
        {
          relationSchemaId: input.schema_id,
          inEntityId: input.in_entity_id,
          outEntityId: input.out_entity_id,
          delta: 1
        }
      ];
    }
    return [];
  });
  await assertTypedRelationCardinality(db, workspace, cardinalityChanges);
  await assertRelationEndpointPairUniqueness(db, workspace, cardinalityChanges);

  const importedAt = new Date();
  const recordVersion = async (
    row: RelationDbResult,
    versionNumber = row.version,
    kind: 'autosave' | 'deleted' = 'autosave',
    createdAt = importedAt,
    createdBy: string | null = authCtx.userId
  ) => {
    await db.catalog.createEntityVersion({
      id: randomUUID(),
      workspace,
      record_id: row.id,
      version_number: versionNumber,
      kind,
      commit_message: null,
      created_at: createdAt,
      created_by: createdBy,
      state: relationToBaseState(row),
      applied_case_revision_id: null
    });
  };

  for (const { existing, input } of preparedRelations) {
    let row: RelationDbResult;
    if (existing) {
      const previous = await db.relation.getRelation(workspace, existing.id);
      httpAssert.present(previous, { status: 409, message: 'Relation changed during import' });
      // Prepared rows for subsequent updates in the same batch have no original version yet.
      // For persisted rows, reject concurrent edits to the data used during preflight.
      httpAssert.true(existing.version == null || existing.version === previous.version, {
        status: 409,
        message: 'Relation changed during import'
      });
      const versions = await db.catalog.listEntityVersions(workspace, previous.id);
      const nextVersion =
        versions.reduce((max, version) => Math.max(max, version.version_number), previous.version) +
        1;

      // Preserve the implicit baseline that temporal queries used for a legacy relation before
      // its first recorded import update. Its original author is unknown.
      if (versions.length === 0 && previous.created_at <= importedAt) {
        await recordVersion(previous, previous.version, 'autosave', previous.created_at, null);
      }

      if (existing.id !== input.id) {
        const deleted = await db.relation.deleteRelation(workspace, existing.id);
        httpAssert.present(deleted, { status: 409, message: 'Relation changed during import' });
        await db.relation.releaseRelationEndpointPairKey?.(workspace, existing.id);
        await recordVersion(deleted, nextVersion, 'deleted');
        row = await db.relation.createRelation(input);
        await db.relation.reserveRelationEndpointPairKey?.(workspace, input);
      } else {
        const updatedRow = await db.relation.updateRelation(
          workspace,
          existing.id,
          {
            data: input.data,
            version: nextVersion,
            approval_policy_override: input.approval_policy_override,
            updated_at: importedAt
          },
          previous.version
        );
        httpAssert.present(updatedRow, { status: 409, message: 'Relation changed during import' });
        row = updatedRow;
      }
      updated++;
    } else {
      row = await db.relation.createRelation(input);
      await db.relation.reserveRelationEndpointPairKey?.(workspace, input);
      created++;
    }
    await recordVersion(row);
    await db.catalog.pruneAutosaveVersions(workspace, row.id, RELATION_AUTOSAVE_KEEP_COUNT);
  }

  return { created, updated, skipped };
};

const normalizeImportedProjectStatus = (
  project: ExportProject
): { status: 'draft' | 'active' | 'complete' | 'cancelled'; pinned: boolean } => {
  // Older archives used 'pinned' and 'archived' as statuses
  if (project.status === 'pinned') return { status: 'active', pinned: true };
  if (project.status === 'archived') return { status: 'cancelled', pinned: false };
  return { status: project.status, pinned: project.pinned ?? false };
};

export const importProjects = async (
  db: DatabaseAdapter,
  workspace: string,
  projects: ExportProject[],
  preserveIds: boolean,
  resolutions: Record<string, ImportResolution>,
  idMapping: IdMapping
): Promise<{ created: number; updated: number }> => {
  const now = new Date();
  const workspaceRow = await db.workspace.getWorkspace(workspace);
  httpAssert.present(workspaceRow, { status: 404, message: `Workspace '${workspace}' not found` });
  const existingProjects = new Map(
    (await db.project.projects.listProjects(workspace)).map(project => [project.id, project])
  );
  const mappedProjects = projects.flatMap(project => {
    if (hasSkipResolution(resolutions, project.id) || resolutions[project.id]?.action === 'merge')
      return [];
    const nextId = idMapping.projects.get(project.id) ?? (preserveIds ? project.id : randomUUID());
    idMapping.projects.set(project.id, nextId);
    return [{ project, nextId }];
  });

  let created = 0;
  let updated = 0;

  for (const { project, nextId } of mappedProjects) {
    const existing = existingProjects.get(nextId);
    const { status, pinned } = normalizeImportedProjectStatus(project);
    const owner = resolveMappedId(idMapping.teams, project.owner);

    if (existing) {
      await db.project.projects.updateProject(workspace, nextId, {
        name: project.name,
        description: project.description,
        owner,
        status,
        color: project.color,
        start_date: project.start_date ?? null,
        target_date: project.target_date ?? null,
        pinned,
        updated_at: now
      });
      updated++;
    } else {
      await db.project.projects.createProject({
        id: nextId,
        workspace,
        public_id: formatPublicId(
          workspaceRow.short_code,
          await db.workspace.allocatePublicId(workspaceRow.short_code, now)
        ),
        name: project.name,
        description: project.description,
        owner,
        status,
        color: project.color,
        start_date: project.start_date ?? null,
        target_date: project.target_date ?? null,
        pinned,
        created_at: now,
        updated_at: now
      });
      created++;
    }
  }

  return { created, updated };
};

// Widgets reference schemas by id in `config.schema`; remap them, including inside nested widget
// lists, so imported dashboards point at the schemas created in this workspace.
const remapDashboardWidgets = (
  widgets: DashboardWidget[],
  schemaIdMap: ReadonlyMap<string, string>
): DashboardWidget[] =>
  resolveTemplateDashboardWidgets(widgets, schemaIdMap).map(widget => {
    const nested = widget.config['widgets'];
    return Array.isArray(nested)
      ? {
          ...widget,
          config: {
            ...widget.config,
            widgets: remapDashboardWidgets(nested as DashboardWidget[], schemaIdMap)
          }
        }
      : widget;
  });

const uniqueName = (name: string, taken: Set<string>): string => {
  const base = name.trim() || 'Dashboard';
  let candidate = base;
  let suffix = 2;
  while (taken.has(candidate.toLocaleLowerCase())) {
    candidate = `${base} (${suffix})`;
    suffix += 1;
  }
  taken.add(candidate.toLocaleLowerCase());
  return candidate;
};

export const importApplications = async (
  db: DatabaseAdapter,
  authCtx: WorkspaceAuthorizationContext,
  workspace: string,
  data: ExportApplicationData,
  resolutions: Record<string, ImportResolution>,
  idMapping: IdMapping
): Promise<{ created: number; updated: number; dashboards: number; warnings: string[] }> => {
  const warnings: string[] = [];
  const now = new Date();
  let created = 0;
  let updated = 0;
  let dashboardCount = 0;

  const writeDashboard = async (
    dashboard: ExportDashboard,
    placement: {
      name: string;
      sort_order: number;
      application_id: string | null;
      application_order: number | null;
    }
  ) => {
    const appKeyTaken =
      dashboard.app_key != null &&
      (await db.dashboard.getByAppKey(workspace, dashboard.app_key)) != null;
    const row = await db.dashboard.create({
      id: randomUUID(),
      workspace,
      name: placement.name,
      key: await uniqueDashboardKey(
        db,
        workspace,
        placement.application_id,
        dashboard.key && isValidDashboardKey(dashboard.key)
          ? dashboard.key
          : dashboardKeyFromName(placement.name)
      ),
      description: dashboard.description,
      sort_order: placement.sort_order,
      app_key: appKeyTaken ? null : dashboard.app_key,
      application_id: placement.application_id,
      application_order: placement.application_order,
      icon: dashboard.icon,
      rail_label: dashboard.rail_label,
      updated_by: authCtx.userId
    });
    await db.dashboard.update(workspace, row.id, {
      layout: remapDashboardWidgets(dashboard.widgets, idMapping.schemas),
      sidebar: dashboard.sidebar,
      updated_by: authCtx.userId
    });
    dashboardCount++;
  };

  const existingTeamIds = new Set((await db.workspace.listTeams(workspace)).map(team => team.id));

  for (const application of data.applications) {
    if (hasSkipResolution(resolutions, application.id)) continue;
    const mode = resolutions[application.id]?.action;
    let row = await db.application.getByKey(workspace, application.key);
    const dashboardsToWrite = application.dashboards;
    let baseOrder = 0;
    const takenNames = new Set<string>();

    if (row) {
      if (mode === 'rename') {
        throw new Error(
          `Renamed application '${application.name}' would replace existing application with key '${application.key}'`
        );
      }
      const existingDashboards = await db.dashboard.listByApplication(workspace, row.id);
      if (mode === 'merge') {
        // Keep the existing application and append the imported dashboards.
        for (const dashboard of existingDashboards)
          takenNames.add(dashboard.name.toLocaleLowerCase());
        baseOrder =
          existingDashboards.reduce((max, d) => Math.max(max, d.application_order ?? -1), -1) + 1;
      } else {
        for (const dashboard of existingDashboards) {
          await db.dashboard.remove(workspace, dashboard.id);
        }
        row =
          (await db.application.update(workspace, row.id, {
            name: application.name,
            description: application.description,
            accent_color: application.accent_color,
            updated_by: authCtx.userId
          })) ?? row;
      }
      updated++;
    } else {
      const existing = await db.application.list(workspace);
      row = await db.application.create({
        id: randomUUID(),
        workspace,
        key: application.key,
        name: application.name,
        description: application.description,
        accent_color: application.accent_color,
        sort_order: existing.reduce((max, item) => Math.max(max, item.sort_order), -1) + 1,
        updated_by: authCtx.userId
      });
      created++;
    }

    for (const [index, dashboard] of dashboardsToWrite.entries()) {
      await writeDashboard(dashboard, {
        name: uniqueName(dashboard.name, takenNames),
        sort_order: baseOrder + index,
        application_id: row.id,
        application_order: baseOrder + index
      });
    }

    if (!application.access_policy && mode !== 'merge') {
      await db.workspace.deleteWorkspaceApplicationAccessPolicy(workspace, application.key);
    } else if (application.access_policy && mode !== 'merge') {
      const teamIds = [
        ...new Set(
          application.access_policy.team_ids.flatMap(teamId => {
            const mapped =
              idMapping.teams.get(teamId) ?? (existingTeamIds.has(teamId) ? teamId : null);
            return mapped == null ? [] : [mapped];
          })
        )
      ];
      if (application.access_policy.mode === 'selected' && teamIds.length === 0) {
        await db.workspace.deleteWorkspaceApplicationAccessPolicy(workspace, application.key);
        warnings.push(
          `Access policy for application '${application.name}' was not imported: no matching teams`
        );
      } else {
        await db.workspace.upsertWorkspaceApplicationAccessPolicy({
          workspace,
          application_id: application.key,
          mode: application.access_policy.mode,
          user_ids: [],
          team_ids: application.access_policy.mode === 'selected' ? teamIds : [],
          created_at: now,
          updated_at: now
        });
      }
    }
  }

  if (data.home_dashboards.length > 0) {
    const existing = await db.dashboard.list(workspace);
    const taken = new Set(
      existing.filter(row => row.application_id == null).map(row => row.name.toLocaleLowerCase())
    );
    let nextOrder =
      existing
        .filter(row => row.application_id == null)
        .reduce((max, row) => Math.max(max, row.sort_order), -1) + 1;
    for (const dashboard of data.home_dashboards) {
      await writeDashboard(dashboard, {
        name: uniqueName(dashboard.name, taken),
        sort_order: nextOrder++,
        application_id: null,
        application_order: null
      });
    }
  }

  return { created, updated, dashboards: dashboardCount, warnings };
};

export const importContentNodes = async (
  db: DatabaseAdapter,
  storage: StorageAdapter | undefined,
  authCtx: WorkspaceAuthorizationContext,
  workspace: string,
  contentNodes: ExportContentNode[],
  preserveIds: boolean,
  resolutions: Record<string, ImportResolution>,
  idMapping: IdMapping,
  contentFiles?: Map<string, Buffer>
): Promise<{ created: number; updated: number }> => {
  const now = new Date();
  const existingNodes = new Map(
    (await db.project.contentNodes.listAllContentNodes(workspace)).map(node => [node.id, node])
  );
  const mappedNodes = contentNodes.flatMap(node => {
    if (!writesContentNode(resolutions, node.id)) return [];
    const nextId = idMapping.content_nodes.get(node.id) ?? (preserveIds ? node.id : randomUUID());
    idMapping.content_nodes.set(node.id, nextId);
    return [{ node, nextId }];
  });

  mappedNodes.sort((a, b) => {
    const depthA = a.node.path.split('/').length;
    const depthB = b.node.path.split('/').length;
    return depthA - depthB || a.node.path.localeCompare(b.node.path);
  });

  let created = 0;
  let updated = 0;

  for (const { node, nextId } of mappedNodes) {
    const existing = existingNodes.get(nextId);
    const projectId = resolveMappedId(idMapping.projects, node.project_id);
    const entityId = resolveMappedId(idMapping.entities, node.entity_id);
    const parentId = resolveMappedId(idMapping.content_nodes, node.parent_id);
    const storageProjectId = resolveStorageScope(workspace, {
      project_id: projectId,
      entity_id: entityId
    });

    const content =
      node.content_file && contentFiles?.has(node.content_file)
        ? contentFiles.get(node.content_file)!
        : undefined;
    const previewBuffer = node.preview_file ? contentFiles?.get(node.preview_file) : undefined;
    const previewSvg = previewBuffer ? previewBuffer.toString('utf8') : null;
    let row!: Awaited<ReturnType<DatabaseAdapter['project']['contentNodes']['upsertContentNode']>>;
    await coordinateContentWrite({
      db,
      storage,
      operation: 'workspace-import-content-node',
      scope: projectId ? 'project' : entityId ? 'entity' : 'workspace',
      nodeIds: [nextId],
      storageChanges:
        content && storage
          ? [
              {
                type: 'write' as const,
                workspace,
                storageId: storageProjectId,
                nodeId: nextId,
                content
              }
            ]
          : undefined,
      writeDatabase: async tx => {
        row = await tx.project.contentNodes.upsertContentNode({
          id: nextId,
          workspace,
          project_id: projectId,
          entity_id: entityId,
          parent_id: parentId,
          path: node.path,
          name: node.name,
          type: node.type,
          size_bytes: node.size_bytes,
          comment_count: 0,
          unresolved_comment_count: 0,
          created_atIfNew: now,
          updated_at: now,
          created_byIfNew: null,
          updated_by: authCtx.userId
        } satisfies ContentNodeDbUpsert);
        if (node.is_folder_default && node.type === 'markdown' && parentId) {
          await tx.project.contentNodes.setContentNodeFolderDefault(workspace, row.id, true, now);
        }
        if (node.type !== 'folder') {
          if (projectId) {
            await tx.project.contentNodes.updateContentNodeDerivedData(
              workspace,
              storageProjectId,
              row.id,
              node.size_bytes,
              0,
              0,
              previewSvg,
              now
            );
            await tx.project.contentNodes.updateContentNodeTemplateStatus(
              workspace,
              storageProjectId,
              row.id,
              node.is_template,
              node.is_workspace_template,
              now
            );
          } else if (entityId) {
            await tx.project.contentNodes.updateContentNodeDerivedData(
              workspace,
              storageProjectId,
              row.id,
              node.size_bytes,
              0,
              0,
              previewSvg,
              now
            );
          } else {
            await tx.project.contentNodes.updateWorkspaceContentNodeDerivedData(
              workspace,
              row.id,
              node.size_bytes,
              0,
              0,
              previewSvg,
              now
            );
          }
        }
      }
    });

    if (existing) {
      updated++;
    } else {
      created++;
    }
  }

  return { created, updated };
};

export const importDocuments = async (
  db: DatabaseAdapter,
  workspace: string,
  documents: ExportDocumentData,
  preserveIds: boolean,
  resolutions: Record<string, ImportResolution>,
  idMapping: IdMapping,
  sourceEntities?: ExportEntity[]
): Promise<{ created: number; templates: number; metadata: number; revisions: number }> => {
  const typeMapping = new Map<string, string>();
  const sourceEntityIdByIdentifier = new Map<string, string>();
  for (const entity of sourceEntities ?? []) {
    sourceEntityIdByIdentifier.set(entity.id, entity.id);
    if (entity.public_id) sourceEntityIdByIdentifier.set(entity.public_id, entity.id);
  }
  const documentReferenceMaps = {
    entityMap: idMapping.entities,
    documentMap: idMapping.content_nodes,
    entityIdentifierMap: sourceEntityIdByIdentifier
  };
  const existingTypes = await db.document.listDocumentTypes(workspace, true);
  let created = 0;
  for (const type of documents.types) {
    if (hasSkipResolution(resolutions, type.id)) continue;
    const resolution = resolutions[type.id];
    const existing = existingTypes.find(
      candidate =>
        candidate.id === type.id || candidate.name.toLowerCase() === type.name.toLowerCase()
    );
    const reuseExisting = existing != null && resolution?.action !== 'rename';
    const nextId = reuseExisting ? existing.id : preserveIds && !existing ? type.id : randomUUID();
    typeMapping.set(type.id, nextId);
    (idMapping.document_types ??= new Map()).set(type.id, nextId);
    const now = new Date();
    const input = {
      name: type.name,
      description: type.description,
      fields: type.fields,
      aiActions: type.aiActions ?? [],
      color: type.color,
      icon: type.icon,
      updated_at: now
    };
    if (reuseExisting) {
      await db.document.updateDocumentType(workspace, nextId, input);
      await db.document.archiveDocumentType(workspace, nextId, type.archived, now);
    } else {
      await db.document.createDocumentType({
        id: nextId,
        workspace,
        ...input,
        created_at: new Date(type.created_at)
      });
      if (type.archived) await db.document.archiveDocumentType(workspace, nextId, true, now);
      created++;
    }
  }
  for (const config of documents.workflow_configs ?? []) {
    const [sourceDocumentTypeId, fieldId] = config.case_subkind.split(':');
    const documentTypeId = typeMapping.get(sourceDocumentTypeId ?? '');
    if (!documentTypeId || !fieldId) continue;
    await db.governanceCaseConfig.upsertCaseConfig({
      workspace,
      case_kind: config.case_kind ?? DOCUMENT_STATUS_CASE_KIND,
      case_subkinds: [encodeCaseSubkind(documentTypeId, fieldId)],
      name: config.name,
      description: config.description,
      enabled: config.enabled,
      config: remapGovernanceConfigTeams(config.config, idMapping.teams),
      updated_at: new Date(),
      updated_by: null
    });
  }
  const existingTemplates = await db.document.listDocumentTemplates(workspace, undefined, true);
  let templates = 0;
  for (const template of documents.templates) {
    if (hasSkipResolution(resolutions, template.id)) continue;
    if (template.project_id != null && !idMapping.projects.has(template.project_id)) continue;
    const projectId = resolveMappedIdOrNull(idMapping.projects, template.project_id);
    const documentTypeId = resolveMappedIdOrNull(typeMapping, template.document_type_id);
    if (template.document_type_id != null && !documentTypeId) continue;
    const resolution = resolutions[template.id];
    const existing = existingTemplates.find(
      candidate =>
        candidate.id === template.id ||
        (candidate.project_id === projectId &&
          candidate.name.toLowerCase() === template.name.toLowerCase())
    );
    const reuseExisting = existing != null && resolution?.action !== 'rename';
    const templateId = reuseExisting
      ? existing.id
      : preserveIds && !existing
        ? template.id
        : randomUUID();
    const sourceType = documents.types.find(type => type.id === template.document_type_id);
    const metadataDefaults = sourceType
      ? remapDocumentMetadataValues(
          sourceType.fields,
          template.metadata_defaults,
          documentReferenceMaps
        )
      : template.metadata_defaults;
    const input = {
      workspace,
      project_id: projectId,
      name: template.name,
      body: template.body,
      document_type_id: documentTypeId ?? null,
      metadata_defaults: metadataDefaults,
      updated_at: new Date()
    };
    if (reuseExisting) {
      await db.document.updateDocumentTemplate(workspace, templateId, input);
      await db.document.archiveDocumentTemplate(
        workspace,
        templateId,
        template.archived,
        new Date()
      );
    } else {
      await db.document.createDocumentTemplate({
        id: templateId,
        ...input,
        created_at: new Date(template.created_at)
      });
      if (template.archived)
        await db.document.archiveDocumentTemplate(workspace, templateId, true, new Date());
      templates++;
    }
  }
  let metadataCount = 0;
  for (const item of documents.metadata) {
    if (!writesContentNode(resolutions, item.node_id)) continue;
    const nodeId = resolveMappedIdOrNull(idMapping.content_nodes, item.node_id);
    if (!nodeId) continue;
    const documentTypeId = resolveMappedIdOrNull(typeMapping, item.document_type_id);
    if (item.document_type_id && !documentTypeId) continue;
    const sourceType = item.document_type_id
      ? documents.types.find(type => type.id === item.document_type_id)
      : null;
    const values = sourceType
      ? remapDocumentMetadataValues(sourceType.fields, item.values, documentReferenceMaps)
      : item.values;
    await db.document.upsertDocumentMetadata({
      workspace,
      node_id: nodeId,
      document_type_id: documentTypeId,
      values,
      generated_metadata: item.generated_metadata ?? {},
      updated_at: new Date()
    });
    const links = remapDocumentLinks(item.links, documentReferenceMaps);
    await db.document.replaceDocumentLinks(workspace, nodeId, links);
    metadataCount++;
  }
  const revisionMapping = new Map<string, string>();
  let revisions = 0;
  const orderedRevisions = [...documents.revisions].sort(
    (left, right) =>
      left.node_id.localeCompare(right.node_id) || left.revision_number - right.revision_number
  );
  for (const revision of orderedRevisions) {
    if (!writesContentNode(resolutions, revision.node_id)) continue;
    const nodeId = resolveMappedIdOrNull(idMapping.content_nodes, revision.node_id);
    if (!nodeId) continue;
    const id = preserveIds ? revision.id : randomUUID();
    const createdBy =
      revision.created_by && (await db.auth.getUser(revision.created_by))
        ? revision.created_by
        : null;
    const documentTypeId = resolveMappedIdOrNull(typeMapping, revision.document_type_id);
    if (revision.document_type_id && !documentTypeId) continue;
    revisionMapping.set(revision.id, id);
    await db.project.markdownRevisions.createMarkdownRevision({
      id,
      workspace,
      node_id: nodeId,
      revision_number: revision.revision_number,
      title: revision.title,
      body: revision.body,
      created_at: new Date(revision.created_at),
      created_by: createdBy,
      restored_from_revision_id: revision.restored_from_revision_id
        ? (revisionMapping.get(revision.restored_from_revision_id) ?? null)
        : null,
      document_type_id: documentTypeId,
      metadata: (() => {
        const sourceType = revision.document_type_id
          ? documents.types.find(type => type.id === revision.document_type_id)
          : null;
        return sourceType
          ? remapDocumentMetadataValues(sourceType.fields, revision.metadata, documentReferenceMaps)
          : revision.metadata;
      })()
    });
    revisions++;
  }
  return { created, templates, metadata: metadataCount, revisions };
};
