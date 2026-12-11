import { assertDirectSchemaEditsAllowed } from '../schemaDraft/schemaChangeMode';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedEvent } from '../../middleware/auth';
import type { DatabaseAdapter } from '../../db/database';
import { runAuthorizedOperation } from '../operation';
import { httpAssert } from '../../utils/httpAssert';
import {
  requireProjectAction,
  requireProjectAccess,
  requireWorkspaceCapability
} from '../auth/authorization';
import type {
  DocumentTemplate,
  DocumentTemplateWrite,
  DocumentType,
  DocumentTypeVersion,
  DocumentTypeDraftWrite,
  DocumentTypeWrite
} from '@arch-register/api-types/documentContract';
import type { PendingFieldChange } from '@arch-register/api-types/common';
import type { DocumentTypeDbResult, DocumentTypeVersionDbResult } from './db/documentDatabase';
import { validateDocumentMetadata, validateDocumentTypeWrite } from './documentValidation';
import { toFieldMigrationFields } from './documentSchemaHelpers';
import {
  buildFieldChangeSummary,
  describeHardBlockedChange,
  planFieldMigrations
} from '../fieldMigration/fieldMigrationPlanning';
import { encodeCaseSubkind } from '../governance/governanceCaseSubkind';

const dbErrorMessages = {
  unique: 'A document type or template with that name already exists',
  foreign: 'The document type, project, or workspace does not exist'
} as const;

const toApiType = (row: DocumentTypeDbResult): DocumentType => ({
  ...row,
  version: row.version ?? 1,
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString()
});

const toApiTypeVersion = (row: DocumentTypeVersionDbResult): DocumentTypeVersion => ({
  version: row.version,
  name: row.name,
  description: row.description,
  fields: row.fields,
  aiActions: row.aiActions,
  color: row.color,
  icon: row.icon,
  changeSummary: row.change_summary,
  publicationId: row.publication_id ?? null,
  createdBy: row.created_by,
  createdAt: row.created_at.toISOString()
});
const toApiTemplate = (
  row: Awaited<ReturnType<DatabaseAdapter['document']['getDocumentTemplate']>>
): DocumentTemplate => {
  httpAssert.present(row, { status: 404, message: 'Document template not found' });
  return {
    ...row,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString()
  };
};

const requireProjectTemplateAccess = async (
  db: DatabaseAdapter,
  ws: string,
  projectId: string,
  authCtx: Parameters<typeof requireProjectAccess>[0],
  edit: boolean
) => {
  const project = await db.project.projects.getProject(ws, projectId);
  httpAssert.present(project, { status: 404, message: `Project '${projectId}' not found` });
  if (edit)
    requireProjectAction(
      authCtx,
      project.owner,
      'edit_project',
      'You do not have permission to manage project templates'
    );
  else requireProjectAccess(authCtx, project.owner);
  return project.id;
};

const requireDocumentType = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  allowArchived: boolean
) => {
  const documentType = await db.document.getDocumentType(workspace, id);
  httpAssert.present(documentType, { status: 400, message: `Document type '${id}' not found` });
  httpAssert.true(allowArchived || !documentType.archived, {
    status: 409,
    message: `Archived document type '${id}' cannot be used for new templates`
  });
  return documentType;
};

const validateTemplateDefaults = (
  fields: DocumentType['fields'],
  metadata: DocumentTemplateWrite['metadata_defaults']
) => {
  const validation = validateDocumentMetadata(fields, metadata, true, true);
  httpAssert.true(validation.errors.length === 0, {
    status: 400,
    message: `Template metadata defaults are invalid: ${validation.errors.join('; ')}`
  });
};

const validateTemplateTypeAndDefaults = async (
  db: DatabaseAdapter,
  workspace: string,
  documentTypeId: string | null,
  allowArchived: boolean,
  metadata: DocumentTemplateWrite['metadata_defaults']
) => {
  if (documentTypeId === null) {
    // An untyped document has no metadata fields, so there is nothing to default
    validateTemplateDefaults([], metadata);
    return;
  }
  const documentType = await requireDocumentType(db, workspace, documentTypeId, allowArchived);
  validateTemplateDefaults(documentType.fields, metadata);
};

export const listDocumentTypes = async (
  db: DatabaseAdapter,
  workspace: string,
  includeArchived: boolean | undefined,
  event: AuthenticatedEvent
): Promise<DocumentType[]> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to retrieve document types',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.view');
      return (await db.document.listDocumentTypes(ws, includeArchived)).map(toApiType);
    }
  });

export const getDocumentType = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  event: AuthenticatedEvent
): Promise<DocumentType> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to retrieve document type',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.view');
      const row = await db.document.getDocumentType(ws, id);
      httpAssert.present(row, { status: 404, message: `Document type '${id}' not found` });
      return toApiType(row);
    }
  });

type DocumentTypeApplyContext = {
  userId: string;
  /** Set when applied as part of a schema draft publication. */
  publicationId?: string | null;
};

/**
 * Authorization-free document type writes, shared by the direct operations and schema draft
 * publish (which passes its transaction handle as `db`).
 */
export const applyCreateDocumentType = async (
  db: DatabaseAdapter,
  ws: string,
  id: string,
  input: DocumentTypeWrite,
  ctx: DocumentTypeApplyContext
) => {
  validateDocumentTypeWrite(input);
  const now = new Date();
  const row = await db.document.createDocumentType({
    ...input,
    id,
    workspace: ws,
    created_at: now,
    updated_at: now
  });
  await db.document.createDocumentTypeVersion({
    id: randomUUID(),
    workspace: ws,
    document_type_id: row.id,
    version: row.version ?? 1,
    name: row.name,
    description: row.description,
    fields: row.fields,
    aiActions: row.aiActions,
    color: row.color,
    icon: row.icon,
    change_summary: buildFieldChangeSummary(null, toFieldMigrationFields(row.fields)),
    publication_id: ctx.publicationId ?? null,
    created_by: ctx.userId,
    created_at: now
  });
  return row;
};

export const applyUpdateDocumentType = async (
  db: DatabaseAdapter,
  ws: string,
  id: string,
  input: DocumentTypeDraftWrite,
  ctx: DocumentTypeApplyContext
) => {
  validateDocumentTypeWrite(input);
  const current = await db.document.getDocumentType(ws, id);
  httpAssert.present(current, { status: 404, message: `Document type '${id}' not found` });

  const fieldMigrations = input.fieldMigrations;
  const templatesForType = (await db.document.listDocumentTemplates(ws, undefined, true)).filter(
    template => template.document_type_id === id
  );

  const usedFieldIds = new Set<string>();
  const currentFieldDataCounts = new Map<string, number>();
  for (const node of await db.project.contentNodes.listAllContentNodes(ws)) {
    const metadata = await db.document.getDocumentMetadata(ws, node.id);
    if (metadata?.document_type_id === id) {
      for (const field of current.fields) {
        if (metadata.values[field.id] !== undefined) {
          usedFieldIds.add(field.id);
          currentFieldDataCounts.set(field.id, (currentFieldDataCounts.get(field.id) ?? 0) + 1);
        }
      }
    }
    for (const revision of await db.project.markdownRevisions.listMarkdownRevisions(ws, node.id)) {
      if (revision.document_type_id !== id) continue;
      for (const field of current.fields)
        if (revision.metadata[field.id] !== undefined) usedFieldIds.add(field.id);
    }
  }
  for (const template of templatesForType) {
    for (const field of current.fields)
      if (template.metadata_defaults[field.id] !== undefined) usedFieldIds.add(field.id);
  }

  // Unlike entity schemas, document types don't block making a field required while
  // documents of that type exist: metadata is validated (and can block) at the point a
  // document is actually saved or a revision restored, not at the type-definition level.
  const fieldMigrationPlan = planFieldMigrations(
    toFieldMigrationFields(current.fields),
    toFieldMigrationFields(input.fields),
    fieldMigrations,
    { decisionRequiredFieldIds: usedFieldIds, applicableFieldIds: usedFieldIds }
  );
  const blocked = fieldMigrationPlan.hardBlocked.filter(
    change => change.kind === 'type-changed' && usedFieldIds.has(change.fieldId)
  );
  httpAssert.true(blocked.length === 0, {
    status: 409,
    message: `Cannot update document type: ${blocked
      .map(change => describeHardBlockedChange(change, 'document data'))
      .join('; ')}`
  });

  const unresolved = fieldMigrationPlan.unresolved;
  if (unresolved.length > 0) {
    const pendingChanges: PendingFieldChange[] = unresolved.map(change => ({
      fieldId: change.fieldId,
      fieldName: change.fieldName,
      kind: change.kind,
      renamedToId: change.renamedToId,
      entityCount: currentFieldDataCounts.get(change.fieldId) ?? 0
    }));
    httpAssert.true(false, {
      status: 409,
      message: `Cannot update document type: field changes require a migration decision (${pendingChanges.map(c => c.fieldName).join(', ')})`,
      data: { code: 'DOCUMENT_TYPE_MIGRATION_REQUIRED', pendingChanges }
    });
  }

  const oldFieldsById = new Map(current.fields.map(field => [field.id, field]));
  const finalFields = [...input.fields];
  for (const fieldId of fieldMigrationPlan.archiveFieldIds) {
    const oldField = oldFieldsById.get(fieldId);
    if (oldField && !finalFields.some(field => field.id === oldField.id)) {
      finalFields.push({ ...oldField, retired: true });
    }
  }
  const dataMigrations = fieldMigrationPlan.dataMigrations;

  const changeSummary = buildFieldChangeSummary(
    toFieldMigrationFields(current.fields),
    toFieldMigrationFields(finalFields),
    fieldMigrations
  );
  const now = new Date();

  const row = await db.core.transaction(async tx => {
    for (const migration of dataMigrations) {
      if (migration.action === 'rename') {
        await tx.document.renameDocumentMetadataField(
          ws,
          id,
          migration.oldFieldId,
          migration.newFieldId
        );
        const oldSubkind = encodeCaseSubkind(id, migration.oldFieldId);
        const config = await tx.governanceCaseConfig.getCaseConfig(
          ws,
          'document.status',
          oldSubkind
        );
        if (config) {
          await tx.governanceCaseConfig.upsertCaseConfig({
            workspace: ws,
            case_kind: config.case_kind,
            case_subkinds: [encodeCaseSubkind(id, migration.newFieldId)],
            name: config.name,
            description: config.description,
            enabled: config.enabled,
            config: config.config,
            updated_at: now,
            updated_by: ctx.userId
          });
          await tx.governanceCaseConfig.deleteCaseConfigForSubkindOrDescendants(ws, oldSubkind);
        }
      } else {
        await tx.document.removeDocumentMetadataField(ws, id, migration.oldFieldId);
        await tx.governanceCaseConfig.deleteCaseConfigForSubkindOrDescendants(
          ws,
          encodeCaseSubkind(id, migration.oldFieldId)
        );
      }
      for (const template of templatesForType) {
        if (template.metadata_defaults[migration.oldFieldId] === undefined) continue;
        const nextDefaults = { ...template.metadata_defaults };
        if (migration.action === 'rename') {
          nextDefaults[migration.newFieldId] = nextDefaults[migration.oldFieldId]!;
        }
        delete nextDefaults[migration.oldFieldId];
        await tx.document.updateDocumentTemplate(ws, template.id, {
          name: template.name,
          body: template.body,
          document_type_id: template.document_type_id,
          metadata_defaults: nextDefaults,
          project_id: template.project_id,
          updated_at: now
        });
      }
    }

    const updated = await tx.document.updateDocumentType(ws, id, {
      ...input,
      fields: finalFields,
      version: (current.version ?? 1) + 1,
      updated_at: now
    });
    httpAssert.present(updated, { status: 404, message: `Document type '${id}' not found` });

    // Any document-type change can affect what a generator produces (prompt, target field,
    // or field definitions), so conservatively mark every existing result outdated. This does
    // not enqueue generation — that only happens on the next actual document edit.
    await tx.document.markGeneratedMetadataOutdatedForDocumentType(ws, id);

    await tx.document.createDocumentTypeVersion({
      id: randomUUID(),
      workspace: ws,
      document_type_id: id,
      version: updated.version ?? 1,
      name: updated.name,
      description: updated.description,
      fields: updated.fields,
      aiActions: updated.aiActions,
      color: updated.color,
      icon: updated.icon,
      change_summary: changeSummary,
      publication_id: ctx.publicationId ?? null,
      created_by: ctx.userId,
      created_at: now
    });

    return updated;
  });
  return row;
};

export const applyDeleteDocumentType = async (db: DatabaseAdapter, ws: string, id: string) => {
  const current = await db.document.getDocumentType(ws, id);
  httpAssert.present(current, { status: 404, message: `Document type '${id}' not found` });
  for (const node of await db.project.contentNodes.listAllContentNodes(ws)) {
    const metadata = await db.document.getDocumentMetadata(ws, node.id);
    if (metadata?.document_type_id === id) {
      httpAssert.true(false, {
        status: 409,
        message: 'Document type is in use and must be archived'
      });
    }
    if (
      (await db.project.markdownRevisions.listMarkdownRevisions(ws, node.id)).some(
        revision => revision.document_type_id === id
      )
    ) {
      httpAssert.true(false, {
        status: 409,
        message: 'Document type is referenced by revision history and must be archived'
      });
    }
  }
  if (
    (await db.document.listDocumentTemplates(ws, undefined, true)).some(
      template => template.document_type_id === id
    )
  ) {
    httpAssert.true(false, {
      status: 409,
      message: 'Document type is used by a template and must be archived'
    });
  }
  await db.document.deleteDocumentType(ws, id);
  await db.governanceCaseConfig.deleteCaseConfigForSubkindOrDescendants(ws, id);
};

export const createDocumentType = async (
  db: DatabaseAdapter,
  workspace: string,
  input: DocumentTypeWrite,
  event: AuthenticatedEvent
): Promise<DocumentType> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to create document type',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.settings');
      await assertDirectSchemaEditsAllowed(db, ws);
      const row = await applyCreateDocumentType(db, ws, randomUUID(), input, {
        userId: authCtx.userId
      });
      return toApiType(row);
    }
  });

export const updateDocumentType = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  input: DocumentTypeWrite,
  event: AuthenticatedEvent
): Promise<DocumentType> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to update document type',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.settings');
      await assertDirectSchemaEditsAllowed(db, ws);
      const row = await applyUpdateDocumentType(db, ws, id, input, { userId: authCtx.userId });
      return toApiType(row);
    }
  });

export const listDocumentTypeVersions = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  event: AuthenticatedEvent
): Promise<DocumentTypeVersion[]> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to retrieve document type version history',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.view');
      const documentType = await db.document.getDocumentType(ws, id);
      httpAssert.present(documentType, { status: 404, message: `Document type '${id}' not found` });
      const versions = await db.document.listDocumentTypeVersions(ws, id);
      return versions.map(toApiTypeVersion);
    }
  });

export const archiveDocumentType = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  archived: boolean,
  event: AuthenticatedEvent
): Promise<DocumentType> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to archive document type',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.settings');
      await assertDirectSchemaEditsAllowed(db, ws);
      const row = await db.document.archiveDocumentType(ws, id, archived, new Date());
      httpAssert.present(row, { status: 404, message: `Document type '${id}' not found` });
      return toApiType(row);
    }
  });

export const deleteDocumentType = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  event: AuthenticatedEvent
) =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to delete document type',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      requireWorkspaceCapability(authCtx, 'ws.settings');
      await assertDirectSchemaEditsAllowed(db, ws);
      await applyDeleteDocumentType(db, ws, id);
      return { deleted: true };
    }
  });

export const listDocumentTemplates = async (
  db: DatabaseAdapter,
  workspace: string,
  projectId: string | null | undefined,
  includeArchived: boolean | undefined,
  event: AuthenticatedEvent
): Promise<DocumentTemplate[]> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to retrieve document templates',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      const resolvedProjectId = projectId
        ? await requireProjectTemplateAccess(db, ws, projectId, authCtx, false)
        : projectId;
      if (!projectId) requireWorkspaceCapability(authCtx, 'ws.view');
      return (await db.document.listDocumentTemplates(ws, resolvedProjectId, includeArchived)).map(
        row => ({
          ...row,
          created_at: row.created_at.toISOString(),
          updated_at: row.updated_at.toISOString()
        })
      );
    }
  });

export const createDocumentTemplate = async (
  db: DatabaseAdapter,
  workspace: string,
  input: DocumentTemplateWrite,
  event: AuthenticatedEvent
): Promise<DocumentTemplate> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to create document template',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      const projectId = input.project_id
        ? await requireProjectTemplateAccess(db, ws, input.project_id, authCtx, true)
        : null;
      await validateTemplateTypeAndDefaults(
        db,
        ws,
        input.document_type_id,
        false,
        input.metadata_defaults ?? {}
      );
      const now = new Date();
      return toApiTemplate(
        await db.document.createDocumentTemplate({
          ...input,
          id: randomUUID(),
          workspace: ws,
          project_id: projectId,
          document_type_id: input.document_type_id,
          metadata_defaults: input.metadata_defaults ?? {},
          created_at: now,
          updated_at: now
        })
      );
    }
  });

export const updateDocumentTemplate = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  input: DocumentTemplateWrite,
  event: AuthenticatedEvent
): Promise<DocumentTemplate> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to update document template',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      const current = await db.document.getDocumentTemplate(ws, id);
      httpAssert.present(current, { status: 404, message: `Document template '${id}' not found` });
      const projectIdInput = input.project_id !== undefined ? input.project_id : current.project_id;
      const documentTypeId = input.document_type_id;
      const projectId = projectIdInput
        ? await requireProjectTemplateAccess(db, ws, projectIdInput, authCtx, true)
        : null;
      if (!projectIdInput) requireWorkspaceCapability(authCtx, 'ws.settings');
      await validateTemplateTypeAndDefaults(
        db,
        ws,
        documentTypeId,
        documentTypeId === current.document_type_id,
        input.metadata_defaults ?? {}
      );
      const now = new Date();
      const row = await db.document.updateDocumentTemplate(ws, id, {
        ...input,
        project_id: projectId,
        document_type_id: documentTypeId,
        metadata_defaults: input.metadata_defaults,
        updated_at: now
      });
      return toApiTemplate(row);
    }
  });

export const archiveDocumentTemplate = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  archived: boolean,
  event: AuthenticatedEvent
): Promise<DocumentTemplate> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to archive document template',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      const current = await db.document.getDocumentTemplate(ws, id);
      httpAssert.present(current, { status: 404, message: `Document template '${id}' not found` });
      if (current.project_id)
        await requireProjectTemplateAccess(db, ws, current.project_id, authCtx, true);
      else requireWorkspaceCapability(authCtx, 'ws.settings');
      return toApiTemplate(await db.document.archiveDocumentTemplate(ws, id, archived, new Date()));
    }
  });

export const deleteDocumentTemplate = async (
  db: DatabaseAdapter,
  workspace: string,
  id: string,
  event: AuthenticatedEvent
) =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to delete document template',
    dbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      const current = await db.document.getDocumentTemplate(ws, id);
      httpAssert.present(current, { status: 404, message: `Document template '${id}' not found` });
      if (current.project_id)
        await requireProjectTemplateAccess(db, ws, current.project_id, authCtx, true);
      else requireWorkspaceCapability(authCtx, 'ws.settings');
      await db.document.deleteDocumentTemplate(ws, id);
      return { deleted: true };
    }
  });
