import { randomUUID } from 'node:crypto';
import type { DatabaseAdapter } from '../../db/database';

import type { WorkspaceAuthorizationContext } from '@arch-register/permissions';

import type {
  ExportConfig,
  ExportSchema,
  ExportRelationSchema,
  ExportEntity,
  ExportRelation,
  ExportProject,
  ExportContentNode,
  ImportExecuteOptions,
  IdMapping,
  ImportDiagnostic,
  WorkspaceImportPlan,
  ExportApplicationData,
  ExportDocumentData
} from './exportTypes';

import { parseImport } from './importParseOperations';
import { resolveMappedId, resolveStorageScope, writesContentNode } from './workspaceRemapping';

type ImportResolution = { action: string; new_name?: string };

const createIdMapping = (): IdMapping => ({
  schemas: new Map(),
  shared_field_groups: new Map(),
  relation_schemas: new Map(),
  entities: new Map(),
  relations: new Map(),
  teams: new Map(),
  lifecycle_states: new Map(),
  projects: new Map(),
  content_nodes: new Map(),
  document_types: new Map()
});

const toSerializableMapping = (mapping: IdMapping): WorkspaceImportPlan['id_mapping'] => ({
  schemas: Object.fromEntries(mapping.schemas),
  shared_field_groups: Object.fromEntries(mapping.shared_field_groups),
  relation_schemas: Object.fromEntries(mapping.relation_schemas),
  entities: Object.fromEntries(mapping.entities),
  relations: Object.fromEntries(mapping.relations),
  teams: Object.fromEntries(mapping.teams),
  lifecycle_states: Object.fromEntries(mapping.lifecycle_states),
  projects: Object.fromEntries(mapping.projects),
  content_nodes: Object.fromEntries(mapping.content_nodes),
  ...(mapping.document_types && {
    document_types: Object.fromEntries(mapping.document_types)
  })
});

const selectSections = <T extends object>(data: T, include: readonly string[]) =>
  Object.fromEntries(Object.entries(data).filter(([section]) => include.includes(section))) as T;

export const buildImportPlan = async (
  db: DatabaseAdapter,
  authCtx: WorkspaceAuthorizationContext,
  workspace: string,
  options: ImportExecuteOptions,
  archiveData: {
    config?: ExportConfig;
    schemas?: ExportSchema[];
    relation_schemas?: ExportRelationSchema[];
    entities?: ExportEntity[];
    relations?: ExportRelation[];
    projects?: ExportProject[];
    content_nodes?: ExportContentNode[];
    documents?: ExportDocumentData;
    applications?: ExportApplicationData;
  },
  contentFiles?: Map<string, Buffer>
): Promise<{ plan: WorkspaceImportPlan; mapping: IdMapping; warnings: string[] }> => {
  // Unselected sections must not raise conflicts or satisfy dependencies
  const data = selectSections(archiveData, options.include);
  const mapping = createIdMapping();
  const parsed = await parseImport(
    db,
    authCtx,
    workspace,
    {
      version: '1.0',
      format: 'zip-multi-file',
      exported_at: '',
      exported_by: '',
      source_workspace: { id: '', name: '', url_slug: '' },
      export_options: options.include,
      files: {},
      statistics: {
        entity_count: 0,
        project_count: 0,
        schema_count: 0,
        relation_schema_count: 0,
        relation_count: 0,
        content_node_count: 0,
        total_content_size_bytes: 0
      },
      checksums: {}
    },
    data
  );
  const diagnostics: ImportDiagnostic[] = (parsed.diagnostics ?? []).filter(
    diagnostic => !(diagnostic.code === 'missing_reference' && diagnostic.item_type === 'documents')
  );
  for (const conflict of parsed.conflicts) {
    const resolution = options.conflict_resolutions[conflict.item_id];
    if (!resolution) {
      diagnostics.push({
        code: 'unresolved_conflict',
        item_type: conflict.type,
        item_id: conflict.item_id,
        message: `Conflict for ${conflict.item_name} requires an explicit resolution`
      });
      continue;
    }
    if (resolution.action === 'rename' && !resolution.new_name?.trim()) {
      diagnostics.push({
        code: 'unresolved_conflict',
        item_type: conflict.type,
        item_id: conflict.item_id,
        message: `A new name is required to rename ${conflict.item_name}`
      });
    }
    if (conflict.conflict_reason === 'missing_dependency' && resolution.action !== 'skip') {
      diagnostics.push({
        code: 'missing_reference',
        item_type: conflict.type,
        item_id: conflict.item_id,
        message: `${conflict.item_name} has a missing dependency and can only be skipped`
      });
    }
    if (conflict.type === 'relations' && resolution.action === 'rename') {
      diagnostics.push({
        code: 'unresolved_conflict',
        item_type: conflict.type,
        item_id: conflict.item_id,
        message: `Relation '${conflict.item_name}' cannot be renamed; choose skip or overwrite`
      });
    }
  }

  const applications = data.applications?.applications ?? [];
  const finalKeys = new Map<string, string>();
  for (const application of applications) {
    const resolution = options.conflict_resolutions[application.id];
    finalKeys.set(
      application.id,
      resolution?.action === 'rename' && resolution.new_name?.trim()
        ? applicationKeyFromRename(application.key, resolution.new_name.trim())
        : application.key
    );
  }
  for (const application of applications) {
    const resolution = options.conflict_resolutions[application.id];
    if (resolution?.action !== 'rename' || !resolution.new_name?.trim()) continue;
    const key = finalKeys.get(application.id)!;
    const existing = await db.application.getByKey(workspace, key);
    const archiveClash = applications.some(
      other => other.id !== application.id && finalKeys.get(other.id) === key
    );
    if (existing || archiveClash) {
      diagnostics.push({
        code: 'unresolved_conflict',
        item_type: 'applications',
        item_id: application.id,
        message: `Renaming ${application.name} to '${resolution.new_name.trim()}' produces key '${key}', which is already used by ${
          existing ? `application '${existing.name}'` : 'another application in the archive'
        }; choose a different name`
      });
    }
  }

  const existingId = (id: string) => {
    const conflict = parsed.conflicts.find(
      item => item.item_id === id && item.existing_item?.['id'] != null
    );
    return conflict?.existing_item?.['id'] as string | undefined;
  };
  const assign = (items: Array<{ id: string }>, bucket: Map<string, string>) => {
    for (const item of items) {
      const resolution = options.conflict_resolutions[item.id];
      if (resolution?.action === 'skip') continue;
      bucket.set(
        item.id,
        (resolution?.action === 'merge' || resolution?.action === 'overwrite') &&
          existingId(item.id)
          ? existingId(item.id)!
          : options.preserve_ids
            ? item.id
            : randomUUID()
      );
    }
  };
  if (options.include.includes('config') && data.config) {
    assign(data.config.teams, mapping.teams);
    assign(data.config.lifecycle_states, mapping.lifecycle_states);
  }
  if (options.include.includes('schemas') && data.schemas) assign(data.schemas, mapping.schemas);
  if (options.include.includes('relation_schemas') && data.relation_schemas) {
    assign(data.relation_schemas, mapping.relation_schemas);
  }
  if (
    (options.include.includes('schemas') && data.schemas) ||
    (options.include.includes('relation_schemas') && data.relation_schemas)
  ) {
    const existingSharedGroups = await db.catalog.listSharedFieldGroups(workspace);
    const existingById = new Map(existingSharedGroups.map(group => [group.id, group]));
    const existingByName = new Map(
      existingSharedGroups.map(group => [group.name.toLowerCase(), group])
    );
    const sharedGroups = new Map(
      [...(data.schemas ?? []), ...(data.relation_schemas ?? [])]
        .flatMap(schema => schema.shared_field_groups ?? [])
        .map(group => [group.id, group])
    );
    for (const group of sharedGroups.values()) {
      const existing = options.preserve_ids
        ? (existingById.get(group.id) ?? existingByName.get(group.name.toLowerCase()))
        : existingByName.get(group.name.toLowerCase());
      mapping.shared_field_groups.set(
        group.id,
        existing?.id ?? (options.preserve_ids ? group.id : randomUUID())
      );
    }
  }
  if (options.include.includes('entities') && data.entities)
    assign(data.entities, mapping.entities);
  if (options.include.includes('relations') && data.relations)
    assign(data.relations, mapping.relations);
  if (options.include.includes('projects') && data.projects)
    assign(data.projects, mapping.projects);
  if (options.include.includes('content_nodes') && data.content_nodes)
    assign(data.content_nodes, mapping.content_nodes);

  const storage_writes: WorkspaceImportPlan['storage_writes'] = [];
  for (const node of data.content_nodes ?? []) {
    if (
      !options.include.includes('content_nodes') ||
      !node.content_file ||
      !mapping.content_nodes.has(node.id) ||
      !writesContentNode(options.conflict_resolutions, node.id)
    )
      continue;
    if (!contentFiles?.has(node.content_file)) {
      diagnostics.push({
        code: 'missing_content_file',
        item_type: 'content_nodes',
        item_id: node.id,
        message: `Content file is missing for ${node.path}`
      });
      continue;
    }
    const projectId = resolveMappedId(mapping.projects, node.project_id);
    const entityId = resolveMappedId(mapping.entities, node.entity_id);
    storage_writes.push({
      workspace,
      storage_id: resolveStorageScope(workspace, {
        project_id: projectId,
        entity_id: entityId
      }),
      node_id: mapping.content_nodes.get(node.id)!,
      source_path: node.content_file
    });
  }
  return {
    warnings: parsed.warnings,
    plan: {
      include: options.include,
      id_mapping: toSerializableMapping(mapping),
      storage_writes,
      conflicts: parsed.conflicts,
      diagnostics
    },
    mapping
  };
};

const resolvedName = (
  id: string,
  fallback: string,
  resolutions: Record<string, ImportResolution>
) => {
  if (resolutions[id]?.action !== 'rename') return fallback;
  const newName = resolutions[id]?.new_name?.trim();
  return newName == null || newName === '' ? fallback : newName;
};

export const applicationKeyFromRename = (originalKey: string, newName: string): string => {
  const key = newName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return key === '' || key === 'home' ? `${originalKey}-copy` : key;
};

export const applyConflictRenames = <
  T extends {
    config?: ExportConfig;
    schemas?: ExportSchema[];
    relation_schemas?: ExportRelationSchema[];
    entities?: ExportEntity[];
    relations?: ExportRelation[];
    projects?: ExportProject[];
    content_nodes?: ExportContentNode[];
    documents?: ExportDocumentData;
    applications?: ExportApplicationData;
  }
>(
  data: T,
  resolutions: Record<string, ImportResolution>
): T => ({
  ...data,
  config: data.config && {
    ...data.config,
    lifecycle_states: data.config.lifecycle_states.map(item => ({
      ...item,
      label: resolvedName(item.id, item.label, resolutions)
    })),
    teams: data.config.teams.map(item => ({
      ...item,
      name: resolvedName(item.id, item.name, resolutions)
    })),
    roles: data.config.roles.map(item => ({
      ...item,
      name: resolvedName(item.id, item.name, resolutions)
    }))
  },
  schemas: data.schemas?.map(item => ({
    ...item,
    name: resolvedName(item.id, item.name, resolutions)
  })),
  relation_schemas: data.relation_schemas?.map(item => ({
    ...item,
    name: resolvedName(item.id, item.name, resolutions)
  })),
  entities: data.entities?.map(item => ({
    ...item,
    name: resolvedName(item.id, item.name, resolutions)
  })),
  projects: data.projects?.map(item => ({
    ...item,
    name: resolvedName(item.id, item.name, resolutions)
  })),
  content_nodes: data.content_nodes?.map(item => ({
    ...item,
    name: resolvedName(item.id, item.name, resolutions)
  })),
  applications: data.applications && {
    ...data.applications,
    applications: data.applications.applications.map(item => {
      if (resolutions[item.id]?.action !== 'rename') return item;
      const newName = resolvedName(item.id, item.name, resolutions);
      return { ...item, name: newName, key: applicationKeyFromRename(item.key, newName) };
    })
  },
  documents: data.documents && {
    ...data.documents,
    types: data.documents.types.map(item => ({
      ...item,
      name: resolvedName(item.id, item.name, resolutions)
    })),
    templates: data.documents.templates.map(item => ({
      ...item,
      name: resolvedName(item.id, item.name, resolutions)
    }))
  },
  relations: data.relations
});
