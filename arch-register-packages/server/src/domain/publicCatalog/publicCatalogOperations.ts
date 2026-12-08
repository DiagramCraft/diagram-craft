import type {
  PublicCatalogApiArtifact,
  PublicCatalogConfig,
  PublicCatalogEntity,
  PublicCatalogTopology,
  PublicCatalogTopologyEdge
} from '@arch-register/api-types/publicCatalogContract';
import { publicCatalogConfigSchema } from '@arch-register/api-types/publicCatalogContract';
import {
  isReferenceOrContainmentField,
  isTypedRelationField
} from '@arch-register/api-types/schemaContract';
import type { AuthenticatedEvent } from '../../middleware/auth';
import type { DatabaseAdapter } from '../../db/database';
import { httpAssert } from '../../utils/httpAssert';
import { isUuidLike } from '../../utils/publicIds';
import { resolveWorkspace } from '../workspace/resolveWorkspace';
import { runAuthorizedOperation } from '../operation';
import { requireWorkspaceCapability } from '../auth/authorization';
import {
  filterKnownAllRestrictedFieldGroups,
  isFieldGroupAccessControlled
} from '../auth/fieldGroupAccessControl';
import type { EntityDbResult, SchemaDbResult } from '../catalog/db/catalogDatabase';
import { catalogReferenceKey } from '../catalog/db/catalogReferenceIndex';
import { isMarkdownNode, readMarkdownBody } from '../project/markdownOperationHelpers';
import { stripMarkdownExtension } from '../project/contentFileHelpers';
import { storageScope } from '../project/projectOperationHelpers';
import type { StorageAdapter } from '../../storage/storage';
import { decodeRefs } from '../../types';
import {
  toApiSpecificationItem,
  toApiSpecificationRevision
} from '../artifact/apiSpecificationOperations';
import { toRevision } from '../artifact/artifactOperations';
import type { ArtifactDbResult } from '../artifact/db/artifactDatabase';
import type { RelationDbResult } from '../catalog/db/relationDatabase';

const DEFAULT_CONFIG: PublicCatalogConfig = {
  enabled: false,
  title: undefined,
  description: undefined,
  indexable: false,
  schemas: [],
  entityOverrides: [],
  pages: [],
  apiArtifacts: []
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseConfig = (value: unknown, enabled: boolean): PublicCatalogConfig => {
  const candidate = isRecord(value) ? { ...value, enabled } : { enabled };
  const parsed = publicCatalogConfigSchema.safeParse(candidate);
  return parsed.success ? parsed.data : { ...DEFAULT_CONFIG };
};

export const getPublicCatalogConfig = async (db: DatabaseAdapter, workspace: string) => {
  const row = await db.publicCatalog.getConfig(workspace);
  return {
    config: parseConfig(row?.config, row?.enabled ?? false),
    updatedAt: row?.updated_at.toISOString() ?? null
  };
};

const normalizedPath = (value: string) => value.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');

/** Keep the public contract Markdown-only even for clients that do not use SafeMarkdown. */
const sanitizePublicMarkdown = (body: string) =>
  body.replace(/<[^>\n]*>/g, '').replace(/\]\(\s*(?:javascript|data|vbscript):[^\n]*\)/gi, ']');

const assertUnique = (values: string[], message: string) => {
  httpAssert.true(new Set(values).size === values.length, { status: 400, message });
};

const configuredPublicFieldIds = (config: PublicCatalogConfig, entity: EntityDbResult) => {
  if (entity.project_id != null) return null;
  // Alias resolution returns the canonical row with redirect metadata for the response.
  const override = config.entityOverrides.find(
    item => item.entityId === entity.id || item.entityId === entity.public_id
  );
  if (override?.mode === 'exclude') return null;
  const schemaPublication = config.schemas.find(item => item.schemaId === entity.schema_id);
  if (!schemaPublication && override?.mode !== 'publish') return null;
  return override?.fieldIds ?? schemaPublication?.fieldIds ?? [];
};

const assertPublicFieldIds = (schema: SchemaDbResult, fieldIds: string[]) => {
  const fieldsById = new Map(schema.fields.map(field => [field.id, field]));
  assertUnique(fieldIds, `Schema '${schema.name}' contains duplicate public field ids`);
  for (const fieldId of fieldIds) {
    const field = fieldsById.get(fieldId);
    httpAssert.present(field, {
      status: 400,
      message: `Field '${fieldId}' does not exist in schema '${schema.name}'`
    });
    httpAssert.true(!isFieldGroupAccessControlled(schema, fieldId), {
      status: 400,
      message: `Field '${field.name}' is protected by a restricted field group and cannot be public`
    });
  }
};

const selectedApiRevisionId = (artifact: ArtifactDbResult, publication: PublicCatalogApiArtifact) =>
  publication.revisionId ?? artifact.current_revision_id;

const validateConfig = async (
  db: DatabaseAdapter,
  workspace: string,
  input: PublicCatalogConfig
) => {
  const schemaIds = input.schemas.map(item => item.schemaId);
  assertUnique(schemaIds, 'Public catalog schemas must be unique');
  const schemas = new Map<string, SchemaDbResult>();
  for (const publication of input.schemas) {
    const schema = await db.catalog.getSchema(workspace, publication.schemaId);
    httpAssert.present(schema, {
      status: 400,
      message: `Public catalog schema '${publication.schemaId}' was not found`
    });
    assertPublicFieldIds(schema, publication.fieldIds);
    schemas.set(schema.id, schema);
  }

  assertUnique(
    input.entityOverrides.map(item => item.entityId),
    'Public catalog entity overrides must be unique'
  );
  for (const override of input.entityOverrides) {
    const entity = await db.catalog.getEntity(workspace, override.entityId);
    httpAssert.present(entity, {
      status: 400,
      message: `Public catalog entity '${override.entityId}' was not found`
    });
    httpAssert.true(entity.project_id == null, {
      status: 400,
      message: 'Project-only entities cannot be published in a workspace catalog'
    });
    const schema =
      schemas.get(entity.schema_id) ?? (await db.catalog.getSchema(workspace, entity.schema_id));
    httpAssert.present(schema, { status: 400, message: 'Entity schema was not found' });
    if (override.fieldIds) assertPublicFieldIds(schema, override.fieldIds);
  }

  assertUnique(
    input.pages.map(page => normalizedPath(page.publicPath)),
    'Public page paths must be unique'
  );
  assertUnique(
    input.pages.map(page => page.nodeId),
    'Public pages must reference unique content nodes'
  );
  for (const page of input.pages) {
    const node = await db.project.contentNodes.getAnyContentNodeById(workspace, page.nodeId);
    httpAssert.present(node, {
      status: 400,
      message: `Public catalog page node '${page.nodeId}' was not found`
    });
    httpAssert.true(isMarkdownNode(node) && node.project_id == null, {
      status: 400,
      message: 'Only non-project Markdown pages can be published'
    });
    if (page.scope === 'workspace') {
      httpAssert.true(node.entity_id == null, {
        status: 400,
        message: 'Workspace pages must belong to the workspace content scope'
      });
    } else {
      httpAssert.string(page.entityId, {
        status: 400,
        message: 'Entity pages require an entity id'
      });
      const entity = await db.catalog.getEntity(workspace, page.entityId!);
      httpAssert.present(entity, { status: 400, message: 'Public page entity was not found' });
      httpAssert.true(entity.project_id == null && node.entity_id === entity.id, {
        status: 400,
        message: 'Entity page node does not belong to the selected global entity'
      });
      httpAssert.true(configuredPublicFieldIds(input, entity) !== null, {
        status: 400,
        message: 'Entity wiki pages require a published entity'
      });
    }
  }

  assertUnique(
    input.apiArtifacts.map(item => item.artifactId),
    'Public API artifacts must be unique'
  );
  for (const publication of input.apiArtifacts) {
    const artifact = await db.artifact.getArtifact(workspace, publication.artifactId);
    httpAssert.present(artifact, {
      status: 400,
      message: `Public API artifact '${publication.artifactId}' was not found`
    });
    httpAssert.true(artifact.artifact_type === 'api-specification', {
      status: 400,
      message: 'Only API specification artifacts can be published'
    });
    const entity = await db.catalog.getEntity(workspace, artifact.entity_id);
    httpAssert.present(entity, {
      status: 400,
      message: 'Public API artifact entity was not found'
    });
    httpAssert.true(entity.project_id == null, {
      status: 400,
      message: 'Project-only entity API artifacts cannot be published'
    });
    httpAssert.true(configuredPublicFieldIds(input, entity) !== null, {
      status: 400,
      message: 'Public API artifacts require a published entity'
    });
    const revisionId = selectedApiRevisionId(artifact, publication);
    httpAssert.present(revisionId, {
      status: 400,
      message: 'Public API artifact does not have a normalized revision selected'
    });
    const revision = await db.artifact.getRevision(workspace, revisionId);
    httpAssert.present(revision, { status: 400, message: 'Public API revision was not found' });
    httpAssert.true(revision.artifact_id === artifact.id, {
      status: 400,
      message: 'Public API revision does not belong to the selected artifact'
    });
    const projection = await db.artifactProjections.apiSpecification.getRevision(
      workspace,
      revision.id
    );
    httpAssert.present(projection, {
      status: 400,
      message: 'Public API revision has not been normalized'
    });
    httpAssert.true(projection.status === 'current', {
      status: 400,
      message: 'Only successfully normalized API revisions can be published'
    });
  }

  return input;
};

export const readPublicCatalogConfig = async (
  db: DatabaseAdapter,
  workspace: string,
  event: AuthenticatedEvent
) =>
  runAuthorizedOperation({
    db,
    event,
    scope: { kind: 'workspace', workspace },
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.view');
      const result = await getPublicCatalogConfig(db, ws);
      return { ...result.config, updatedAt: result.updatedAt };
    }
  });

export const replacePublicCatalogConfig = async (
  db: DatabaseAdapter,
  workspace: string,
  input: PublicCatalogConfig,
  event: AuthenticatedEvent
) =>
  runAuthorizedOperation({
    db,
    event,
    scope: { kind: 'workspace', workspace },
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.settings');
      const config = input.enabled ? await validateConfig(db, ws, input) : input;
      const row = await db.publicCatalog.upsertConfig({
        workspace: ws,
        enabled: config.enabled,
        config: config as unknown as Record<string, unknown>,
        updated_at: new Date(),
        updated_by: event.context.user.id
      });
      return { ...config, updatedAt: row.updated_at.toISOString() };
    }
  });

export const getPublicCatalogSelectorOptions = async (db: DatabaseAdapter, workspace: string) => {
  const [schemas, entities, workspaceNodes] = await Promise.all([
    db.catalog.listSchemas(workspace),
    db.catalog.listEntities(workspace),
    db.project.contentNodes.listWorkspaceContentNodes(workspace)
  ]);
  const schemasById = new Map(schemas.map(schema => [schema.id, schema]));

  const selectorSchemas = schemas
    .map(schema => ({
      id: schema.id,
      name: schema.name,
      description: schema.description,
      keyPrefix: schema.key_prefix,
      fields: schema.fields.map(field => {
        const selectable = !isFieldGroupAccessControlled(schema, field.id);
        return {
          id: field.id,
          name: field.name,
          type: field.type,
          selectable,
          ...(selectable ? {} : { reason: 'Restricted field groups cannot be published' })
        };
      })
    }))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));

  const selectorEntities = entities
    .map(entity => {
      const projectOnly = entity.project_id != null;
      return {
        id: entity.id,
        publicId: entity.public_id,
        slug: entity.slug,
        name: entity.name,
        schemaId: entity.schema_id,
        schemaName: schemasById.get(entity.schema_id)?.name ?? entity.schema_name,
        projectOnly,
        selectable: !projectOnly,
        ...(projectOnly ? { reason: 'Project-only entities cannot be published' } : {})
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));

  const workspacePages = workspaceNodes
    .filter(node => isMarkdownNode(node) && node.project_id == null && node.entity_id == null)
    .map(node => ({
      nodeId: node.id,
      scope: 'workspace' as const,
      entityId: null,
      entityPublicId: null,
      entityName: null,
      path: stripMarkdownExtension(node.path),
      name: node.name,
      selectable: true
    }));

  const entityPages = (
    await Promise.all(
      entities.map(async entity => {
        const nodes = await db.project.contentNodes.listEntityContentNodes(workspace, entity.id);
        const projectOnly = entity.project_id != null;
        return nodes
          .filter(
            node => isMarkdownNode(node) && node.project_id == null && node.entity_id === entity.id
          )
          .map(node => ({
            nodeId: node.id,
            scope: 'entity' as const,
            entityId: entity.id,
            entityPublicId: entity.public_id,
            entityName: entity.name,
            path: stripMarkdownExtension(node.path),
            name: node.name,
            selectable: !projectOnly,
            ...(projectOnly ? { reason: 'Project-only entity pages cannot be published' } : {})
          }));
      })
    )
  ).flat();

  const apiArtifacts = (
    await Promise.all(
      entities.map(async entity => {
        const artifacts = await db.artifact.listArtifacts(workspace, entity.id);
        return Promise.all(
          artifacts
            .filter(artifact => artifact.artifact_type === 'api-specification')
            .map(async artifact => {
              const revisionSummaries = await db.artifact.listRevisionSummaries(
                workspace,
                artifact.id
              );
              const revisions = (
                await Promise.all(
                  revisionSummaries.map(async revision => {
                    const projection = await db.artifactProjections.apiSpecification.getRevision(
                      workspace,
                      revision.id
                    );
                    if (!projection) return null;
                    const selectable = projection.status === 'current';
                    return {
                      ...toApiSpecificationRevision(
                        revision,
                        projection,
                        artifact.current_revision_id === revision.id
                      ),
                      selectable,
                      ...(selectable
                        ? {}
                        : { reason: 'Only successfully normalized revisions can be published' })
                    };
                  })
                )
              ).filter((revision): revision is NonNullable<typeof revision> => revision !== null);
              const projectOnly = entity.project_id != null;
              const selectable = !projectOnly && revisions.some(revision => revision.selectable);
              const reason = projectOnly
                ? 'Project-only entity API artifacts cannot be published'
                : revisions.length === 0
                  ? 'No normalized API revision is available'
                  : selectable
                    ? undefined
                    : 'No successfully normalized API revision is available';
              return {
                artifactId: artifact.id,
                entityId: entity.id,
                entityPublicId: entity.public_id,
                entityName: entity.name,
                label:
                  artifact.location?.trim() ||
                  artifact.source_key?.trim() ||
                  `API specification ${artifact.id.slice(0, 8)}`,
                status: artifact.status,
                currentRevisionId: artifact.current_revision_id,
                revisions,
                selectable,
                ...(reason ? { reason } : {})
              };
            })
        );
      })
    )
  ).flat();

  return {
    schemas: selectorSchemas,
    entities: selectorEntities,
    pages: [...workspacePages, ...entityPages].sort(
      (left, right) =>
        left.scope.localeCompare(right.scope) ||
        (left.entityName ?? '').localeCompare(right.entityName ?? '') ||
        left.path.localeCompare(right.path) ||
        left.nodeId.localeCompare(right.nodeId)
    ),
    apiArtifacts: apiArtifacts.sort(
      (left, right) =>
        left.entityName.localeCompare(right.entityName) ||
        left.label.localeCompare(right.label) ||
        left.artifactId.localeCompare(right.artifactId)
    )
  };
};

export const readPublicCatalogSelectorOptions = async (
  db: DatabaseAdapter,
  workspace: string,
  event: AuthenticatedEvent
) =>
  runAuthorizedOperation({
    db,
    event,
    scope: { kind: 'workspace', workspace },
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.settings');
      return getPublicCatalogSelectorOptions(db, ws);
    }
  });

export const previewPublicCatalogConfig = async (
  db: DatabaseAdapter,
  workspace: string,
  input: PublicCatalogConfig,
  event: AuthenticatedEvent
) =>
  runAuthorizedOperation({
    db,
    event,
    scope: { kind: 'workspace', workspace },
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.settings');
      const config = await validateConfig(db, ws, input);
      const manifestConfig = config.enabled ? config : { ...config, enabled: true };
      return {
        enabled: config.enabled,
        manifest: await buildPublicCatalogManifest(db, workspace, ws, manifestConfig)
      };
    }
  });

type PublishedEntity = { entity: EntityDbResult; schema: SchemaDbResult; fieldIds: string[] };

type PublishedEntityLookup = ReadonlyMap<string, EntityDbResult>;
type RelationRowsBySchema = Map<string, Promise<RelationDbResult[]>>;
type PublicTopologyDirection = 'both' | 'incoming' | 'outgoing';
type PublicTopologyEdgeKind = PublicCatalogTopologyEdge['kind'];
type PublicTopologyCandidateEdge = {
  from: PublishedEntity;
  to: PublishedEntity;
  kind: PublicTopologyEdgeKind;
  label: string;
};

const PUBLIC_TOPOLOGY_NODE_LIMIT = 200;
const PUBLIC_TOPOLOGY_EDGE_LIMIT = 500;

const getPublishedEntity = async (
  db: DatabaseAdapter,
  workspace: string,
  config: PublicCatalogConfig,
  entity: EntityDbResult,
  getSchema = (schemaId: string) => db.catalog.getSchema(workspace, schemaId)
): Promise<PublishedEntity | null> => {
  if (!config.enabled) return null;
  const requestedFieldIds = configuredPublicFieldIds(config, entity);
  if (requestedFieldIds === null) return null;
  const schema = await getSchema(entity.schema_id);
  if (!schema) return null;
  const fieldIds = requestedFieldIds.filter(
    fieldId =>
      schema.fields.some(field => field.id === fieldId) &&
      !isFieldGroupAccessControlled(schema, fieldId)
  );
  return { entity, schema, fieldIds };
};

const publishedEntityLookup = (published: PublishedEntity[]): Map<string, EntityDbResult> =>
  new Map(
    published.flatMap(item => [
      [item.entity.id, item.entity],
      [item.entity.public_id, item.entity]
    ])
  );

const resolvePublishedTarget = async (
  db: DatabaseAdapter,
  workspace: string,
  config: PublicCatalogConfig,
  identifier: string,
  publishedByIdentifier: PublishedEntityLookup
) => {
  const candidate =
    publishedByIdentifier.get(identifier) ?? (await db.catalog.getEntity(workspace, identifier));
  if (!candidate) return null;
  if (publishedByIdentifier.has(candidate.id)) return candidate;
  const published = await getPublishedEntity(db, workspace, config, candidate);
  return published?.entity ?? null;
};

const loadRelationRows = async (
  db: DatabaseAdapter,
  workspace: string,
  relationSchemaId: string
): Promise<RelationDbResult[]> => {
  const rows: RelationDbResult[] = [];
  let offset = 0;
  const pageSize = 200;
  while (true) {
    const page = await db.relation.listRelations(
      workspace,
      { schemaId: relationSchemaId },
      { limit: pageSize, offset }
    );
    rows.push(...page.items);
    if (page.items.length === 0 || rows.length >= page.total) return rows;
    offset += page.items.length;
  }
};

const getRelationRows = (
  db: DatabaseAdapter,
  workspace: string,
  relationSchemaId: string,
  cache: RelationRowsBySchema
) => {
  const cached = cache.get(relationSchemaId);
  if (cached) return cached;
  const promise = loadRelationRows(db, workspace, relationSchemaId);
  cache.set(relationSchemaId, promise);
  return promise;
};

const resolveReferenceLabels = async (
  db: DatabaseAdapter,
  workspace: string,
  config: PublicCatalogConfig,
  raw: unknown,
  publishedByIdentifier: PublishedEntityLookup
) => {
  const labels: string[] = [];
  for (const identifier of decodeRefs(raw)) {
    const target = await resolvePublishedTarget(
      db,
      workspace,
      config,
      identifier,
      publishedByIdentifier
    );
    if (target) labels.push(target.name);
  }
  return labels;
};

const resolveTypedRelationLabels = async (
  db: DatabaseAdapter,
  workspace: string,
  config: PublicCatalogConfig,
  entity: EntityDbResult,
  field: Extract<SchemaDbResult['fields'][number], { type: 'typedRelation' }>,
  publishedByIdentifier: PublishedEntityLookup,
  relationRowsBySchema: RelationRowsBySchema
) => {
  const relations = await getRelationRows(
    db,
    workspace,
    field.relationSchemaId,
    relationRowsBySchema
  );
  const labels: string[] = [];
  for (const relation of relations) {
    const ownerId = field.direction === 'out' ? relation.out_entity_id : relation.in_entity_id;
    if (ownerId !== entity.id) continue;
    const targetId = field.direction === 'out' ? relation.in_entity_id : relation.out_entity_id;
    const target = await resolvePublishedTarget(
      db,
      workspace,
      config,
      targetId,
      publishedByIdentifier
    );
    if (target) labels.push(target.name);
  }
  return labels;
};

const toPublicEntity = async (
  db: DatabaseAdapter,
  workspace: string,
  config: PublicCatalogConfig,
  published: PublishedEntity,
  publishedByIdentifier: PublishedEntityLookup = new Map(),
  relationRowsBySchema: RelationRowsBySchema = new Map()
): Promise<PublicCatalogEntity> => {
  const { entity, schema, fieldIds } = published;
  const safeData = filterKnownAllRestrictedFieldGroups(schema, entity.data);
  const selectedFields = schema.fields.filter(field => fieldIds.includes(field.id));
  const fieldEntries = await Promise.all(
    selectedFields.map(async field => {
      if (isTypedRelationField(field)) {
        return [
          field.id,
          await resolveTypedRelationLabels(
            db,
            workspace,
            config,
            entity,
            field,
            publishedByIdentifier,
            relationRowsBySchema
          )
        ] as const;
      }
      if (!(field.id in safeData)) return null;
      if (isReferenceOrContainmentField(field)) {
        const labels = await resolveReferenceLabels(
          db,
          workspace,
          config,
          safeData[field.id],
          publishedByIdentifier
        );
        return [
          field.id,
          field.type === 'containment' || field.maxCount === 1 ? (labels[0] ?? null) : labels
        ] as const;
      }
      return [field.id, safeData[field.id]] as const;
    })
  );
  const fields = Object.fromEntries(fieldEntries.filter(entry => entry !== null));
  const apiArtifacts = await listPublicApiArtifactSummaries(db, workspace, config, entity);
  return {
    publicId: entity.public_id,
    slug: entity.slug,
    name: entity.name,
    namespace: entity.namespace,
    description: entity.description,
    owner: entity.owner_name,
    lifecycle: entity.lifecycle_label,
    tags: entity.tags,
    updatedAt: entity.updated_at.toISOString(),
    schema: {
      id: schema.id,
      name: schema.name,
      keyPrefix: schema.key_prefix,
      fields: selectedFields.map(field => ({ id: field.id, name: field.name, type: field.type }))
    },
    fields,
    apiArtifacts,
    ...(entity.redirect ? { redirect: entity.redirect } : {})
  };
};

const listPublishedEntities = async (
  db: DatabaseAdapter,
  workspace: string,
  config: PublicCatalogConfig
) => {
  const entities = await db.catalog.listEntities(workspace);
  const published: PublishedEntity[] = [];
  for (const entity of entities) {
    const item = await getPublishedEntity(db, workspace, config, entity);
    if (item) published.push(item);
  }
  return published;
};

const comparePublicTopologyEdges = (
  left: PublicTopologyCandidateEdge,
  right: PublicTopologyCandidateEdge
) => {
  const leftKey = [
    left.from.entity.public_id,
    left.to.entity.public_id,
    left.kind,
    left.label
  ].join('\u0000');
  const rightKey = [
    right.from.entity.public_id,
    right.to.entity.public_id,
    right.kind,
    right.label
  ].join('\u0000');
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
};

const publicTopologyRelationLabel = (field: SchemaDbResult['fields'][number]) => {
  if ('predicate' in field && typeof field.predicate === 'string' && field.predicate.trim()) {
    return field.predicate.trim();
  }
  return field.name;
};

const createPublicTopologyReader = (
  db: DatabaseAdapter,
  workspace: string,
  config: PublicCatalogConfig
) => {
  const schemas = new Map<string, SchemaDbResult | null>();
  const entities = new Map<string, PublishedEntity | null>();
  const identifiers = new Map<string, PublishedEntity | null>();

  const publish = async (entity: EntityDbResult) => {
    if (entities.has(entity.id)) return entities.get(entity.id) ?? null;
    const published = await getPublishedEntity(db, workspace, config, entity, async schemaId => {
      if (!schemas.has(schemaId)) {
        schemas.set(schemaId, await db.catalog.getSchema(workspace, schemaId));
      }
      return schemas.get(schemaId) ?? null;
    });
    entities.set(entity.id, published);
    if (published) {
      identifiers.set(entity.id, published);
      identifiers.set(entity.public_id, published);
    }
    return published;
  };

  const byId = async (id: string) => {
    if (entities.has(id)) return entities.get(id) ?? null;
    const entity = await db.catalog.getEntityById(workspace, id);
    if (entity) return await publish(entity);
    entities.set(id, null);
    return null;
  };

  const byIdentifier = async (identifier: string) => {
    if (identifiers.has(identifier)) return identifiers.get(identifier) ?? null;
    const entity = await db.catalog.getEntity(workspace, identifier);
    // SQLite imports can preserve internal IDs that predate the UUID format.
    const published = entity
      ? await publish(entity)
      : db.core.driver === 'sqlite' && !isUuidLike(identifier)
        ? await byId(identifier)
        : null;
    identifiers.set(identifier, published);
    return published;
  };

  const selectedFields = (source: PublishedEntity) =>
    source.schema.fields.filter(field => source.fieldIds.includes(field.id));

  type TopologyField = SchemaDbResult['fields'][number];
  const typedFields = new Map<string, Map<string, TopologyField[]>>();
  const getTypedFields = (owner: PublishedEntity) => {
    const cached = typedFields.get(owner.entity.id);
    if (cached) return cached;
    const fields = new Map<string, TopologyField[]>();
    for (const field of selectedFields(owner)) {
      if (!isTypedRelationField(field)) continue;
      const key = `${field.direction}:${field.relationSchemaId}`;
      const matching = fields.get(key) ?? [];
      matching.push(field);
      fields.set(key, matching);
    }
    typedFields.set(owner.entity.id, fields);
    return fields;
  };

  const neighbors = async (current: PublishedEntity, direction: PublicTopologyDirection) => {
    const edges = new Map<string, PublicTopologyCandidateEdge>();
    const currentId = current.entity.id;
    const addEdge = (
      from: PublishedEntity,
      to: PublishedEntity,
      kind: PublicTopologyEdgeKind,
      field: SchemaDbResult['fields'][number]
    ) => {
      const edge = { from, to, kind, label: publicTopologyRelationLabel(field) };
      edges.set(publicTopologyEdgeKey(edge), edge);
    };

    if (direction !== 'incoming') {
      for (const field of selectedFields(current)) {
        if (!isReferenceOrContainmentField(field)) continue;
        for (const identifier of decodeRefs(current.entity.data[field.id])) {
          const target = await byIdentifier(identifier);
          if (target) addEdge(current, target, field.type, field);
        }
      }
    }

    if (direction !== 'outgoing') {
      const aliases = await db.catalog.listRetiredEntityIdentifiers(workspace, currentId);
      const targetIdentifiers = [currentId, current.entity.public_id, ...aliases];
      const targetKeys = new Set(targetIdentifiers.map(catalogReferenceKey));
      const candidates = await db.catalog.listIncomingReferenceCandidates(
        workspace,
        targetIdentifiers
      );
      for (const { sourceId, fieldId } of candidates) {
        const source = await byId(sourceId);
        if (!source?.fieldIds.includes(fieldId)) continue;
        const field = source.schema.fields.find(item => item.id === fieldId);
        if (!field || !isReferenceOrContainmentField(field)) continue;
        for (const identifier of decodeRefs(source.entity.data[fieldId])) {
          if (
            targetKeys.has(catalogReferenceKey(identifier)) &&
            (await byIdentifier(identifier))?.entity.id === currentId
          ) {
            addEdge(source, current, field.type, field);
            break;
          }
        }
      }
    }

    if (direction === 'outgoing' && getTypedFields(current).size === 0) {
      return [...edges.values()].sort(comparePublicTopologyEdges);
    }
    const incident = await db.relation.listRelationsForEntity(workspace, currentId);
    // Each typed field describes an edge from the endpoint that owns the field.
    // The repository labels its buckets using the opposite endpoint convention.
    const addTypedEdges = async (
      relations: RelationDbResult[],
      ownerEndpoint: 'in' | 'out',
      ownerIsCurrent: boolean
    ) => {
      if (ownerIsCurrent ? direction === 'incoming' : direction === 'outgoing') return;
      for (const relation of relations) {
        const ownerId = ownerEndpoint === 'in' ? relation.in_entity_id : relation.out_entity_id;
        const targetId = ownerEndpoint === 'in' ? relation.out_entity_id : relation.in_entity_id;
        const owner = ownerIsCurrent ? current : await byId(ownerId);
        if (!owner) continue;
        const fields = getTypedFields(owner).get(`${ownerEndpoint}:${relation.schema_id}`);
        if (!fields) continue;
        const target = ownerIsCurrent ? await byId(targetId) : current;
        if (!target) continue;
        for (const field of fields) addEdge(owner, target, 'typed', field);
      }
    };

    await addTypedEdges(incident.outgoing, 'in', true);
    await addTypedEdges(incident.outgoing, 'out', false);
    await addTypedEdges(incident.incoming, 'out', true);
    await addTypedEdges(incident.incoming, 'in', false);
    return [...edges.values()].sort(comparePublicTopologyEdges);
  };

  return { publish, neighbors };
};

const publicTopologyEdgeKey = (edge: PublicTopologyCandidateEdge) =>
  [edge.from.entity.public_id, edge.to.entity.public_id, edge.kind, edge.label].join('\u0000');

const toPublicTopologyNode = (published: PublishedEntity, isRoot: boolean) => ({
  publicId: published.entity.public_id,
  slug: published.entity.slug,
  name: published.entity.name,
  schema: {
    name: published.schema.name,
    keyPrefix: published.schema.key_prefix
  },
  isRoot
});

const toPublicTopologyEdge = (edge: PublicTopologyCandidateEdge): PublicCatalogTopologyEdge => ({
  id: `edge:${edge.kind}:${edge.from.entity.public_id}:${edge.to.entity.public_id}:${edge.label}`,
  from: edge.from.entity.public_id,
  to: edge.to.entity.public_id,
  label: edge.label,
  kind: edge.kind
});

export const getPublicCatalogTopology = async (
  db: DatabaseAdapter,
  workspaceSlug: string,
  entityPublicId: string,
  query: { depth: number; direction: PublicTopologyDirection }
): Promise<PublicCatalogTopology> => {
  const { workspace, config } = await requirePublicCatalog(db, workspaceSlug);
  const requestedRoot = await db.catalog.getEntity(workspace, entityPublicId);
  httpAssert.present(requestedRoot, { status: 404, message: 'Published entity not found' });
  const reader = createPublicTopologyReader(db, workspace, config);
  const root = await reader.publish(requestedRoot);
  httpAssert.present(root, { status: 404, message: 'Published entity not found' });

  const nodeDepth = new Map<string, number>([[root.entity.id, 0]]);
  const nodeOrder: PublishedEntity[] = [root];
  const queue: PublishedEntity[] = [root];
  const selectedEdges = new Map<string, PublicTopologyCandidateEdge>();
  let truncated = false;

  traversal: while (queue.length > 0) {
    const current = queue.shift()!;
    const currentDepth = nodeDepth.get(current.entity.id)!;
    if (currentDepth >= query.depth) continue;

    for (const edge of await reader.neighbors(current, query.direction)) {
      const neighbor =
        query.direction === 'incoming' && edge.to.entity.id === current.entity.id
          ? edge.from
          : query.direction === 'outgoing' && edge.from.entity.id === current.entity.id
            ? edge.to
            : edge.from.entity.id === current.entity.id
              ? edge.to
              : edge.from;
      const edgeKey = publicTopologyEdgeKey(edge);
      const hasNode = nodeDepth.has(neighbor.entity.id);
      if (!selectedEdges.has(edgeKey) && selectedEdges.size >= PUBLIC_TOPOLOGY_EDGE_LIMIT) {
        truncated = true;
        break traversal;
      }
      if (!hasNode && nodeOrder.length >= PUBLIC_TOPOLOGY_NODE_LIMIT) {
        truncated = true;
        continue;
      }
      if (!selectedEdges.has(edgeKey)) selectedEdges.set(edgeKey, edge);
      if (hasNode) continue;
      nodeDepth.set(neighbor.entity.id, currentDepth + 1);
      nodeOrder.push(neighbor);
      queue.push(neighbor);
    }
  }

  return {
    rootPublicId: root.entity.public_id,
    nodes: nodeOrder.map(item => toPublicTopologyNode(item, item.entity.id === root.entity.id)),
    edges: [...selectedEdges.values()].sort(comparePublicTopologyEdges).map(toPublicTopologyEdge),
    depth: query.depth,
    direction: query.direction,
    truncated,
    limits: {
      nodes: PUBLIC_TOPOLOGY_NODE_LIMIT,
      edges: PUBLIC_TOPOLOGY_EDGE_LIMIT
    },
    ...(requestedRoot.redirect ? { redirect: requestedRoot.redirect } : {})
  };
};

const requirePublicCatalog = async (db: DatabaseAdapter, workspaceSlug: string) => {
  const workspace = await resolveWorkspace(db.catalog, workspaceSlug);
  const { config } = await getPublicCatalogConfig(db, workspace);
  httpAssert.true(config.enabled, { status: 404, message: 'Public catalog is not enabled' });
  return { workspace, config };
};

const resolvePublishedApiRevision = async (
  db: DatabaseAdapter,
  workspace: string,
  artifact: ArtifactDbResult,
  publication: PublicCatalogApiArtifact,
  requestedRevisionId?: string
) => {
  const revisionId = selectedApiRevisionId(artifact, publication);
  if (!revisionId || (requestedRevisionId !== undefined && requestedRevisionId !== revisionId)) {
    return null;
  }
  const revision = await db.artifact.getRevisionSummary(workspace, artifact.id, revisionId);
  if (!revision) return null;
  const projection = await db.artifactProjections.apiSpecification.getRevision(
    workspace,
    revisionId
  );
  if (projection?.status !== 'current') return null;
  return { revision, projection };
};

const readPublicApiArtifactSummary = async (
  db: DatabaseAdapter,
  workspace: string,
  artifact: ArtifactDbResult,
  publication: PublicCatalogApiArtifact,
  entity: EntityDbResult
) => {
  if (artifact.artifact_type !== 'api-specification') return null;
  const selected = await resolvePublishedApiRevision(db, workspace, artifact, publication);
  if (!selected) return null;
  return {
    artifactId: artifact.id,
    entityPublicId: entity.public_id,
    title: selected.projection.title,
    protocol: selected.projection.protocol,
    currentRevisionId: selected.revision.id,
    rawAvailable: publication.exposeRaw
  };
};

const buildPublicCatalogManifest = async (
  db: DatabaseAdapter,
  workspaceSlug: string,
  workspace: string,
  config: PublicCatalogConfig
) => {
  const published = await listPublishedEntities(db, workspace, config);
  const schemaIds = new Set([
    ...config.schemas.map(publication => publication.schemaId),
    ...published.map(item => item.schema.id)
  ]);
  const schemaPublications = await Promise.all(
    [...schemaIds].map(async schemaId => {
      const schema = await db.catalog.getSchema(workspace, schemaId);
      if (!schema) return null;
      const selectedFieldIds = new Set(
        published.filter(item => item.schema.id === schema.id).flatMap(item => item.fieldIds)
      );
      const configuredFieldIds =
        config.schemas.find(item => item.schemaId === schema.id)?.fieldIds ?? [];
      const fieldIds = [...new Set([...selectedFieldIds, ...configuredFieldIds])].filter(
        fieldId =>
          schema.fields.some(field => field.id === fieldId) &&
          !isFieldGroupAccessControlled(schema, fieldId)
      );
      return {
        id: schema.id,
        name: schema.name,
        description: schema.description,
        keyPrefix: schema.key_prefix,
        fields: schema.fields
          .filter(field => fieldIds.includes(field.id))
          .map(field => ({ id: field.id, name: field.name, type: field.type }))
      };
    })
  );
  const pages = await listPublicPages(db, workspace, config, published);
  const apiArtifacts = await Promise.all(
    config.apiArtifacts.map(async publication => {
      const artifact = await db.artifact.getArtifact(workspace, publication.artifactId);
      if (!artifact) return null;
      const entity = published.find(item => item.entity.id === artifact.entity_id)?.entity;
      if (!entity) return null;
      return readPublicApiArtifactSummary(db, workspace, artifact, publication, entity);
    })
  );
  return {
    workspace: workspaceSlug,
    title: config.title?.trim() || 'Public catalog',
    description: config.description ?? '',
    indexable: config.indexable,
    schemas: schemaPublications.filter(
      (schema): schema is NonNullable<(typeof schemaPublications)[number]> => schema !== null
    ),
    pages,
    apiArtifacts: apiArtifacts.filter(
      (artifact): artifact is NonNullable<(typeof apiArtifacts)[number]> => artifact !== null
    ),
    entityCount: published.length,
    endpoints: {
      entities: `/api/public/v1/${encodeURIComponent(workspaceSlug)}/entities`,
      topology: `/api/public/v1/${encodeURIComponent(workspaceSlug)}/topology`,
      wiki: `/api/public/v1/${encodeURIComponent(workspaceSlug)}/wiki`
    }
  };
};

export const getPublicCatalogManifest = async (db: DatabaseAdapter, workspaceSlug: string) => {
  const { workspace, config } = await requirePublicCatalog(db, workspaceSlug);
  return buildPublicCatalogManifest(db, workspaceSlug, workspace, config);
};

export const listPublicCatalogEntities = async (
  db: DatabaseAdapter,
  workspaceSlug: string,
  query: { q?: string; schema?: string; limit: number; offset: number }
) => {
  const { workspace, config } = await requirePublicCatalog(db, workspaceSlug);
  const published = await listPublishedEntities(db, workspace, config);
  const q = query.q?.trim().toLowerCase();
  const filtered = published.filter(item => {
    if (
      query.schema &&
      item.schema.id !== query.schema &&
      item.schema.key_prefix !== query.schema
    ) {
      return false;
    }
    if (!q) return true;
    return [item.entity.name, item.entity.slug, item.entity.description]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });
  const page = filtered.slice(query.offset, query.offset + query.limit);
  const publishedByIdentifier = publishedEntityLookup(published);
  const relationRowsBySchema: RelationRowsBySchema = new Map();
  return {
    items: await Promise.all(
      page.map(item =>
        toPublicEntity(db, workspace, config, item, publishedByIdentifier, relationRowsBySchema)
      )
    ),
    total: filtered.length
  };
};

export const getPublicCatalogEntity = async (
  db: DatabaseAdapter,
  workspaceSlug: string,
  entityPublicId: string
) => {
  const { workspace, config } = await requirePublicCatalog(db, workspaceSlug);
  const entity = await db.catalog.getEntity(workspace, entityPublicId);
  httpAssert.present(entity, { status: 404, message: 'Published entity not found' });
  const published = await getPublishedEntity(db, workspace, config, entity);
  httpAssert.present(published, { status: 404, message: 'Published entity not found' });
  return await toPublicEntity(db, workspace, config, published, publishedEntityLookup([published]));
};

const pageMatchesScope = (
  page: PublicCatalogConfig['pages'][number],
  node: { project_id: string | null; entity_id: string | null },
  entity: EntityDbResult | null
) => {
  if (page.scope === 'workspace') return node.project_id == null && node.entity_id == null;
  return (
    node.project_id == null &&
    entity != null &&
    page.entityId != null &&
    (page.entityId === entity.id ||
      page.entityId === entity.public_id ||
      page.entityId === entity.redirect?.from) &&
    node.entity_id === entity.id
  );
};

const listPublicPages = async (
  db: DatabaseAdapter,
  workspace: string,
  config: PublicCatalogConfig,
  published: PublishedEntity[]
) => {
  const publishedById = new Map(published.map(item => [item.entity.id, item.entity]));
  const pages = [];
  for (const page of [...config.pages].sort(
    (a, b) => a.order - b.order || a.publicPath.localeCompare(b.publicPath)
  )) {
    const node = await db.project.contentNodes.getAnyContentNodeById(workspace, page.nodeId);
    if (!node || !isMarkdownNode(node)) continue;
    const entity = node.entity_id ? (publishedById.get(node.entity_id) ?? null) : null;
    if (page.scope === 'entity' && !entity) continue;
    const scopedEntity =
      page.scope === 'entity' && page.entityId != null
        ? await db.catalog.getEntity(workspace, page.entityId)
        : entity;
    if (!pageMatchesScope(page, node, scopedEntity)) continue;
    pages.push({
      path: normalizedPath(page.publicPath),
      label: page.label?.trim() || node.name,
      scope: page.scope,
      entityPublicId: entity?.public_id ?? null
    });
  }
  return pages;
};

export const getPublicCatalogWikiPage = async (
  db: DatabaseAdapter,
  storage: StorageAdapter,
  workspaceSlug: string,
  publicPath: string
) => {
  const { workspace, config } = await requirePublicCatalog(db, workspaceSlug);
  const wantedPath = normalizedPath(publicPath);
  const page = config.pages.find(item => normalizedPath(item.publicPath) === wantedPath);
  httpAssert.present(page, { status: 404, message: 'Published wiki page not found' });
  const node = await db.project.contentNodes.getAnyContentNodeById(workspace, page.nodeId);
  httpAssert.present(node, { status: 404, message: 'Published wiki page not found' });
  httpAssert.true(isMarkdownNode(node) && node.project_id == null, {
    status: 404,
    message: 'Published wiki page not found'
  });
  let entity: EntityDbResult | null = null;
  if (page.scope === 'entity') {
    httpAssert.present(page.entityId, { status: 404, message: 'Published wiki page not found' });
    entity = await db.catalog.getEntity(workspace, page.entityId!);
    httpAssert.present(entity, { status: 404, message: 'Published wiki page not found' });
    const published = await getPublishedEntity(db, workspace, config, entity);
    httpAssert.present(published, { status: 404, message: 'Published wiki page not found' });
  }
  httpAssert.true(pageMatchesScope(page, node, entity), {
    status: 404,
    message: 'Published wiki page not found'
  });
  const content = await storage.read(workspace, storageScope(workspace, node), node.id);
  return {
    path: wantedPath,
    label: page.label?.trim() || node.name,
    scope: page.scope,
    entityPublicId: entity?.public_id ?? null,
    body: sanitizePublicMarkdown(readMarkdownBody(content)),
    updatedAt: node.updated_at.toISOString()
  };
};

const getPublishedArtifact = async (
  db: DatabaseAdapter,
  workspace: string,
  config: PublicCatalogConfig,
  entityPublicId: string,
  artifactId: string
) => {
  const publication = config.apiArtifacts.find(item => item.artifactId === artifactId);
  httpAssert.present(publication, { status: 404, message: 'Published API artifact not found' });
  const entity = await db.catalog.getEntity(workspace, entityPublicId);
  httpAssert.present(entity, { status: 404, message: 'Published API artifact not found' });
  httpAssert.true(entity.project_id == null, {
    status: 404,
    message: 'Published API artifact not found'
  });
  const published = await getPublishedEntity(db, workspace, config, entity);
  httpAssert.present(published, { status: 404, message: 'Published API artifact not found' });
  const artifact = await db.artifact.getArtifact(workspace, artifactId);
  httpAssert.present(artifact, { status: 404, message: 'Published API artifact not found' });
  httpAssert.true(
    artifact.entity_id === entity.id && artifact.artifact_type === 'api-specification',
    {
      status: 404,
      message: 'Published API artifact not found'
    }
  );
  return { publication, artifact, redirect: entity.redirect };
};

export const listPublicApiSpecificationRevisions = async (
  db: DatabaseAdapter,
  workspaceSlug: string,
  entityPublicId: string,
  artifactId: string
) => {
  const { workspace, config } = await requirePublicCatalog(db, workspaceSlug);
  const { publication, artifact } = await getPublishedArtifact(
    db,
    workspace,
    config,
    entityPublicId,
    artifactId
  );
  const selected = await resolvePublishedApiRevision(db, workspace, artifact, publication);
  if (!selected) return [];
  const { revision, projection } = selected;
  return [
    toApiSpecificationRevision(revision, projection, artifact.current_revision_id === revision.id)
  ];
};

export const listPublicApiSpecification = async (
  db: DatabaseAdapter,
  workspaceSlug: string,
  entityPublicId: string,
  artifactId: string,
  revisionId: string,
  query: {
    q?: string;
    resource?: string;
    action?: string;
    kind?: 'operation' | 'message';
    tag?: string;
    deprecated?: boolean;
    limit: number;
    offset: number;
  }
) => {
  const { workspace, config } = await requirePublicCatalog(db, workspaceSlug);
  const { publication, artifact, redirect } = await getPublishedArtifact(
    db,
    workspace,
    config,
    entityPublicId,
    artifactId
  );
  const selected = await resolvePublishedApiRevision(
    db,
    workspace,
    artifact,
    publication,
    revisionId
  );
  httpAssert.present(selected, { status: 404, message: 'Published API revision not found' });
  const { revision, projection } = selected;
  const page = await db.artifactProjections.apiSpecification.listItems(
    workspace,
    revision.id,
    query,
    query
  );
  return {
    revision: toApiSpecificationRevision(
      revision,
      projection,
      artifact.current_revision_id === revision.id
    ),
    items: page.items.map(toApiSpecificationItem),
    total: page.total,
    limit: query.limit,
    offset: query.offset,
    ...(redirect ? { redirect } : {})
  };
};

export const getPublicApiSpecificationRaw = async (
  db: DatabaseAdapter,
  workspaceSlug: string,
  entityPublicId: string,
  artifactId: string,
  revisionId: string
) => {
  const { workspace, config } = await requirePublicCatalog(db, workspaceSlug);
  const { publication, artifact, redirect } = await getPublishedArtifact(
    db,
    workspace,
    config,
    entityPublicId,
    artifactId
  );
  httpAssert.true(publication.exposeRaw, {
    status: 404,
    message: 'Raw API source is not published'
  });
  const selected = await resolvePublishedApiRevision(
    db,
    workspace,
    artifact,
    publication,
    revisionId
  );
  httpAssert.present(selected, { status: 404, message: 'Published API revision not found' });
  const revision = await db.artifact.getRevision(workspace, selected.revision.id);
  httpAssert.present(revision, { status: 404, message: 'Published API revision not found' });
  return {
    ...toRevision(revision),
    content: revision.content,
    ...(redirect ? { redirect } : {})
  };
};

export const listPublicApiArtifactSummaries = async (
  db: DatabaseAdapter,
  workspace: string,
  config: PublicCatalogConfig,
  entity: EntityDbResult
) => {
  const result = [];
  for (const publication of config.apiArtifacts) {
    const artifact = await db.artifact.getArtifact(workspace, publication.artifactId);
    if (!artifact || artifact.entity_id !== entity.id) continue;
    const summary = await readPublicApiArtifactSummary(
      db,
      workspace,
      artifact,
      publication,
      entity
    );
    if (summary) result.push(summary);
  }
  return result;
};
