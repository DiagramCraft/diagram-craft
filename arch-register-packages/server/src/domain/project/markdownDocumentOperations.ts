import { createHash, randomUUID } from 'node:crypto';
import { HTTPError } from 'h3';
import type { DatabaseAdapter } from '../../db/database';
import type { StorageAdapter } from '../../storage/storage';
import type { AuthenticatedEvent } from '../../middleware/auth';
import { runAuthorizedOperation, type WorkspaceOperationContext } from '../operation';
import { requireWorkspaceCapability } from '../auth/authorization';
import { writeAudit, extractEntityFields, computeChanges } from '../audit/db/auditLogging';

import { getMarkdownAttachmentNodes } from './contentNodeRoleUtils';
import { toApiProjectFile } from './projectHelpers';
import type { ContentNodeDbResult, MarkdownRevisionDbResult } from './db/projectDatabase';
import { httpAssert } from '../../utils/httpAssert';
import type { ContentScopeResolver } from './contentScope';
import {
  contentNodeScopeFields,
  contentParentId,
  ENTITY_SCOPE,
  PROJECT_SCOPE,
  WORKSPACE_SCOPE
} from './contentScope';
import {
  MARKDOWN_REVISION_CONFLICT,
  type MarkdownContent,
  type MarkdownRevisionDetail,
  type MarkdownRevisionSummary,
  type MarkdownSaveResponse
} from '@arch-register/api-types/projectMarkdownContract';
import type { ProjectFile } from '@arch-register/api-types/projectContentContract';

const EMPTY_MARKDOWN_BODY = JSON.stringify({ body: '' });

import type { DocumentMetadata } from '@arch-register/api-types/documentContract';

import {
  assertDocumentMetadataValid,
  assertNoExternalDocumentFieldWrites,
  documentLinkTargetsFromBody,
  validateDocumentMetadata
} from '../document/documentValidation';
import type { ExternalUpdateEnvelope } from '@arch-register/api-types/common';
import {
  applyExternalFieldUpdate,
  assertNoExternalFieldWrites,
  assertValidExternalUpdateTarget
} from '../externalMetadata/externalMetadataHelpers';

import {
  coordinateContentWrite,
  withContentNodeReservation,
  type ContentWriter
} from './contentWriteCoordinator';
import { scheduleMetadataGenerationForDocument } from '../document/documentMetadataGenerationJob';
import { projectDbErrorMessages, assertContentPathWritable } from './projectOperationHelpers';

import {
  toApiMarkdownRevisionSummary,
  toApiMarkdownRevisionDetail,
  createContentNodeRevision,
  getDocumentState,
  metadataEquals,
  outdateGeneratedMetadata,
  resolveDocumentMetadata,
  resolveMarkdownNodeScope,
  isMarkdownNode,
  readMarkdownBody
} from './markdownOperationHelpers';
import {
  applyDocumentWorkflowSave,
  getDocumentWorkflowStatuses,
  listDocumentWorkflowHistory
} from '../document/documentWorkflowOperations';
const createScopedMarkdownDoc = async (
  scope: ContentScopeResolver,
  db: DatabaseAdapter,
  storage: StorageAdapter,
  ws: string,
  authCtx: WorkspaceOperationContext['authCtx'],
  identifier: string | undefined,
  name: string,
  folder: string | undefined
): Promise<ProjectFile> => {
  const resolved = await scope.resolve(db, ws, identifier, authCtx, 'edit');
  const nodes = await resolved.listNodes(db, ws);
  const filePath = folder ? `${folder}/${name}.md` : `${name}.md`;
  assertContentPathWritable(nodes, filePath);
  const content = Buffer.from(EMPTY_MARKDOWN_BODY);
  const timestamp = new Date();
  const nodeId = randomUUID();
  let row!: ContentNodeDbResult;
  await coordinateContentWrite({
    db,
    storage,
    operation: 'create-markdown',
    scope: resolved.kind,
    nodeIds: [nodeId],
    storageChanges: [
      {
        type: 'write',
        workspace: ws,
        storageId: resolved.storageId,
        nodeId,
        content
      }
    ],
    writeDatabase: async tx => {
      row = await tx.project.contentNodes.upsertContentNode({
        id: nodeId,
        workspace: ws,
        ...contentNodeScopeFields(resolved),
        parent_id: contentParentId(nodes, filePath),
        path: filePath,
        name,
        type: 'markdown',
        size_bytes: content.length,
        comment_count: 0,
        unresolved_comment_count: 0,
        created_atIfNew: timestamp,
        updated_at: timestamp,
        created_byIfNew: authCtx.userId,
        updated_by: authCtx.userId
      });
    },
    afterCommit: [
      {
        name: 'audit',
        run: tx =>
          writeAudit(tx, {
            userId: authCtx.userId,
            workspace: ws,
            operation: 'create',
            entityType: 'content_node',
            entityId: nodeId,
            entityName: row.name,
            changes: { new: extractEntityFields(row) },
            metadata: { ...resolved.auditMetadata, path: filePath }
          })
      }
    ]
  });
  return toApiProjectFile(row);
};

export const saveNewMarkdownContent = async (
  db: DatabaseAdapter,
  storage: StorageAdapter,
  workspace: string,
  input: {
    scope: 'project' | 'entity' | 'workspace';
    project_id?: string;
    entity_id?: string;
    name: string;
    folder?: string;
    body: string;
    document_type_id?: string | null;
    metadata: DocumentMetadata;
  },
  event: AuthenticatedEvent
): Promise<ProjectFile> =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to create markdown document',
    dbErrorMessages: projectDbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      const scope =
        input.scope === 'project'
          ? PROJECT_SCOPE
          : input.scope === 'entity'
            ? ENTITY_SCOPE
            : WORKSPACE_SCOPE;
      const identifier =
        input.scope === 'project'
          ? input.project_id
          : input.scope === 'entity'
            ? input.entity_id
            : undefined;
      if (input.scope === 'project')
        httpAssert.present(input.project_id, {
          status: 400,
          message: 'Project identifier is required'
        });
      if (input.scope === 'entity')
        httpAssert.present(input.entity_id, {
          status: 400,
          message: 'Entity identifier is required'
        });
      const resolved = await scope.resolve(db, ws, identifier, authCtx, 'edit');
      const nodes = await resolved.listNodes(db, ws);
      const filePath = input.folder ? `${input.folder}/${input.name}.md` : `${input.name}.md`;
      assertContentPathWritable(nodes, filePath);
      // Without this the upsert below would update the existing node in place, leaving the new
      // node id unreferenced and failing later on a foreign key.
      httpAssert.true(!nodes.some(node => node.path === filePath), {
        status: 409,
        message: `A document named '${input.name}' already exists here`
      });
      const documentType = input.document_type_id
        ? await db.document.getDocumentType(ws, input.document_type_id)
        : null;
      if (input.document_type_id)
        httpAssert.present(documentType, {
          status: 400,
          message: `Document type '${input.document_type_id}' not found`
        });
      if (documentType) {
        httpAssert.true(!documentType.archived, {
          status: 409,
          message: `Archived document type '${documentType.id}' cannot be selected for a new document`
        });
      }
      const resolvedMetadata = documentType
        ? await resolveDocumentMetadata(db, ws, documentType.fields, input.metadata)
        : { values: input.metadata, links: [] };
      assertDocumentMetadataValid(documentType?.fields ?? [], resolvedMetadata.values, true);
      const nodeId = randomUUID();
      const timestamp = new Date();
      const content = Buffer.from(JSON.stringify({ body: input.body }), 'utf8');
      let row!: ContentNodeDbResult;
      await coordinateContentWrite({
        db,
        storage,
        operation: 'create-markdown-document',
        scope: resolved.kind,
        nodeIds: [nodeId],
        storageChanges: [
          { type: 'write', workspace: ws, storageId: resolved.storageId, nodeId, content }
        ],
        writeDatabase: async tx => {
          row = await tx.project.contentNodes.upsertContentNode({
            id: nodeId,
            workspace: ws,
            ...contentNodeScopeFields(resolved),
            parent_id: contentParentId(nodes, filePath),
            path: filePath,
            name: input.name,
            type: 'markdown',
            size_bytes: content.length,
            comment_count: 0,
            unresolved_comment_count: 0,
            created_atIfNew: timestamp,
            updated_at: timestamp,
            created_byIfNew: authCtx.userId,
            updated_by: authCtx.userId
          });
          const revision = await createContentNodeRevision(
            tx,
            ws,
            nodeId,
            input.body,
            input.name,
            authCtx.userId,
            timestamp,
            null,
            input.document_type_id,
            resolvedMetadata.values,
            tx
          );
          const effectiveMetadata = await applyDocumentWorkflowSave(tx, {
            workspace: ws,
            nodeId,
            documentType,
            currentMetadata: {},
            nextMetadata: resolvedMetadata.values,
            changeKind: 'major',
            isNew: true,
            initiatorUserId: authCtx.userId,
            sourceRevision: revision.revision_number
          });
          if (input.document_type_id || Object.keys(effectiveMetadata).length > 0) {
            await tx.document.upsertDocumentMetadata({
              workspace: ws,
              node_id: nodeId,
              document_type_id: input.document_type_id ?? null,
              values: effectiveMetadata,
              generated_metadata: {},
              updated_at: timestamp
            });
            await tx.document.replaceDocumentLinks(ws, nodeId, resolvedMetadata.links);
          }
          await tx.document.replaceBodyDocumentLinks(
            ws,
            nodeId,
            documentLinkTargetsFromBody(input.body)
          );
        },
        afterCommit: [
          {
            name: 'audit',
            run: tx =>
              writeAudit(tx, {
                userId: authCtx.userId,
                workspace: ws,
                operation: 'create',
                entityType: 'content_node',
                entityId: row.id,
                entityName: row.name,
                changes: { new: extractEntityFields(row) },
                metadata: { ...resolved.auditMetadata, path: filePath }
              })
          }
        ]
      });
      return toApiProjectFile(row);
    }
  });

export const createProjectMarkdownDoc = async (
  db: DatabaseAdapter,
  storage: StorageAdapter,
  workspace: string,
  projectId: string,
  name: string,
  folder: string | undefined,
  event: AuthenticatedEvent
): Promise<ProjectFile> => {
  return runAuthorizedOperation({
    db,
    event,
    scope: { kind: 'workspace', workspace },
    fallback: 'Failed to create project markdown document',
    dbErrorMessages: projectDbErrorMessages,
    operation: ({ ws, authCtx }) =>
      createScopedMarkdownDoc(PROJECT_SCOPE, db, storage, ws, authCtx, projectId, name, folder)
  });
};

export const createEntityMarkdownDoc = async (
  db: DatabaseAdapter,
  storage: StorageAdapter,
  workspace: string,
  entityId: string,
  name: string,
  folder: string | undefined,
  event: AuthenticatedEvent
): Promise<ProjectFile> => {
  return runAuthorizedOperation({
    db,
    event,
    scope: { kind: 'workspace', workspace },
    fallback: 'Failed to create entity markdown document',
    dbErrorMessages: projectDbErrorMessages,
    operation: ({ ws, authCtx }) =>
      createScopedMarkdownDoc(ENTITY_SCOPE, db, storage, ws, authCtx, entityId, name, folder)
  });
};

export const createWorkspaceMarkdownDoc = async (
  db: DatabaseAdapter,
  storage: StorageAdapter,
  workspace: string,
  name: string,
  folder: string | undefined,
  event: AuthenticatedEvent
): Promise<ProjectFile> => {
  return runAuthorizedOperation({
    db,
    event,
    scope: { kind: 'workspace', workspace },
    fallback: 'Failed to create workspace markdown document',
    dbErrorMessages: projectDbErrorMessages,
    operation: ({ ws, authCtx }) =>
      createScopedMarkdownDoc(WORKSPACE_SCOPE, db, storage, ws, authCtx, undefined, name, folder)
  });
};

const markdownRevisionToken = (
  node: Pick<ContentNodeDbResult, 'id' | 'name'>,
  revisionNumber: number,
  body: string,
  documentTypeId: string | null,
  metadata: DocumentMetadata
) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        node.id,
        revisionNumber,
        node.name,
        body,
        documentTypeId,
        Object.keys(metadata)
          .sort()
          .map(key => [key, metadata[key]])
      ])
    )
    .digest('hex');

const currentMarkdownRevisionToken = async (
  db: DatabaseAdapter,
  ws: string,
  node: ContentNodeDbResult,
  body: string,
  document: Awaited<ReturnType<typeof getDocumentState>>
) =>
  markdownRevisionToken(
    node,
    (await db.project.markdownRevisions.getNextMarkdownRevisionNumber(ws, node.id)) - 1,
    body,
    document.documentTypeId,
    document.metadata
  );

const markdownRevisionConflict = () =>
  new HTTPError({
    status: 409,
    message: 'The wiki page changed since it was loaded.',
    data: { reason: MARKDOWN_REVISION_CONFLICT, expected: true }
  });

const assertMarkdownRevision = (actual: string, expected: string) => {
  if (actual !== expected) throw markdownRevisionConflict();
};

const reserveMarkdownNode =
  <T>(
    nodeId: string,
    operation: (context: WorkspaceOperationContext, write: ContentWriter) => Promise<T>
  ) =>
  (context: WorkspaceOperationContext) =>
    withContentNodeReservation(context.ws, nodeId, write => operation(context, write));

const checkMarkdownRevisionBeforePublish = async (
  tx: DatabaseAdapter,
  storage: StorageAdapter,
  ws: string,
  originalNode: ContentNodeDbResult,
  storageId: string,
  expected: string
) => {
  const node = await tx.project.contentNodes.getAnyContentNodeById(ws, originalNode.id, 'update');
  if (
    !node ||
    !isMarkdownNode(node) ||
    node.mount_id !== originalNode.mount_id ||
    node.project_id !== originalNode.project_id ||
    node.entity_id !== originalNode.entity_id ||
    node.path !== originalNode.path ||
    node.parent_id !== originalNode.parent_id
  ) {
    throw markdownRevisionConflict();
  }
  const body = readMarkdownBody(await storage.read(ws, storageId, node.id));
  const document = await getDocumentState(tx, ws, node);
  assertMarkdownRevision(
    await currentMarkdownRevisionToken(tx, ws, node, body, document),
    expected
  );
  return document;
};

export const getMarkdownContent = async (
  db: DatabaseAdapter,
  storage: StorageAdapter,
  workspace: string,
  nodeId: string,
  event: AuthenticatedEvent
): Promise<MarkdownContent> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to retrieve markdown content',
    dbErrorMessages: projectDbErrorMessages,
    operation: reserveMarkdownNode(nodeId, async ({ ws, authCtx }) => {
      const read = async (db: DatabaseAdapter): Promise<MarkdownContent> => {
        const node = await db.project.contentNodes.getAnyContentNodeById(
          ws,
          nodeId,
          db.core.isTransaction ? 'share' : undefined
        );
        httpAssert.present(node, {
          status: 404,
          message: `Markdown document '${nodeId}' not found`
        });
        httpAssert.true(isMarkdownNode(node), {
          status: 400,
          message: 'Node is not a markdown document'
        });
        const resolved = await resolveMarkdownNodeScope(db, ws, authCtx, node, 'read');
        const siblingNodes = await resolved.listNodes(db, ws);
        const attachments = getMarkdownAttachmentNodes(siblingNodes, node.id).map(toApiProjectFile);
        const content = await storage.read(ws, resolved.storageId, node.id);
        const document = await getDocumentState(db, ws, node);
        const body = readMarkdownBody(content);
        return {
          revision: await currentMarkdownRevisionToken(db, ws, node, body, document),
          body,
          attachments,
          document_type: document.documentType
            ? {
                ...document.documentType,
                version: document.documentType.version ?? 1,
                created_at: document.documentType.created_at.toISOString(),
                updated_at: document.documentType.updated_at.toISOString()
              }
            : null,
          document_type_id: document.documentTypeId,
          metadata: document.metadata,
          generated_metadata: document.generatedMetadata,
          available_fields: document.availableFields,
          retired_fields: document.retiredFields,
          ...(document.documentType
            ? {
                workflow: await getDocumentWorkflowStatuses(
                  db,
                  ws,
                  node.id,
                  document.documentType,
                  document.metadata
                )
              }
            : {})
        };
      };
      return db.core.driver === 'postgres' ? db.core.transaction(read) : read(db);
    })
  });
};

export const saveMarkdownContent = async (
  db: DatabaseAdapter,
  storage: StorageAdapter,
  workspace: string,
  nodeId: string,
  baseRevision: string,
  body: string,
  name: string | undefined,
  documentTypeId: string | null | undefined,
  metadata: DocumentMetadata | undefined,
  event: AuthenticatedEvent,
  external?: ExternalUpdateEnvelope,
  allowTypeMigration = false,
  changeKind: 'minor' | 'major' = 'minor',
  initiationFieldValues?: Record<string, unknown>
): Promise<MarkdownSaveResponse> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to save markdown content',
    dbErrorMessages: projectDbErrorMessages,
    operation: reserveMarkdownNode(nodeId, async ({ ws, authCtx }, write) => {
      const node = await db.project.contentNodes.getAnyContentNodeById(ws, nodeId);
      httpAssert.present(node, {
        status: 404,
        message: `Markdown document '${nodeId}' not found`
      });
      httpAssert.true(isMarkdownNode(node), {
        status: 400,
        message: 'Node is not a markdown document'
      });
      const resolved = await resolveMarkdownNodeScope(db, ws, authCtx, node, 'edit');
      const currentDocument = await getDocumentState(db, ws, node);
      const previousBody = readMarkdownBody(await storage.read(ws, resolved.storageId, node.id));
      assertMarkdownRevision(
        await currentMarkdownRevisionToken(db, ws, node, previousBody, currentDocument),
        baseRevision
      );
      const nextDocumentTypeId =
        documentTypeId === undefined ? currentDocument.documentTypeId : documentTypeId;
      const rawNextMetadata = metadata ?? currentDocument.metadata;
      const nextDocumentType = nextDocumentTypeId
        ? await db.document.getDocumentType(ws, nextDocumentTypeId)
        : null;
      const resolvedMetadata = nextDocumentType
        ? await resolveDocumentMetadata(db, ws, nextDocumentType.fields, rawNextMetadata)
        : { values: rawNextMetadata, links: [] };
      const nextMetadata = resolvedMetadata.values;
      const typeChanged = currentDocument.documentTypeId !== (nextDocumentTypeId ?? null);
      httpAssert.true(!typeChanged || allowTypeMigration, {
        status: 409,
        message: 'Changing or removing a document type requires an explicit migration'
      });
      if (allowTypeMigration && typeChanged && nextDocumentTypeId === null) {
        httpAssert.true(Object.keys(nextMetadata).length === 0, {
          status: 409,
          message: 'Remove all metadata before removing the document type'
        });
      }
      if (nextDocumentTypeId) {
        httpAssert.present(nextDocumentType, {
          status: 400,
          message: `Document type '${nextDocumentTypeId}' not found`
        });
        httpAssert.true(
          !nextDocumentType.archived || currentDocument.documentTypeId === nextDocumentTypeId,
          {
            status: 409,
            message: `Archived document type '${nextDocumentTypeId}' cannot be selected for a new document`
          }
        );
        assertDocumentMetadataValid(
          nextDocumentType.fields,
          nextMetadata,
          true,
          allowTypeMigration && typeChanged
        );
      } else if (!allowTypeMigration || !typeChanged) {
        assertDocumentMetadataValid([], nextMetadata, true);
      }
      const documentFields = currentDocument.availableFields.concat(currentDocument.retiredFields);
      if (external) {
        requireWorkspaceCapability(
          authCtx,
          'ent.external_update',
          'You do not have permission to perform external updates on documents'
        );
        httpAssert.true(!typeChanged, {
          status: 400,
          message: 'External updates cannot change the document type'
        });
        const otherFields = assertValidExternalUpdateTarget(
          documentFields,
          external,
          currentDocument.metadata,
          nextMetadata
        );
        assertNoExternalFieldWrites(otherFields, currentDocument.metadata, nextMetadata);
      } else if (!typeChanged) {
        assertNoExternalDocumentFieldWrites(documentFields, currentDocument.metadata, nextMetadata);
      }
      const content = Buffer.from(JSON.stringify({ body }), 'utf8');
      const timestamp = new Date();
      const nextName = name?.trim() ? name.trim() : node.name;
      const bodyChanged = previousBody !== body;
      const metadataChanged = !metadataEquals(currentDocument.metadata, nextMetadata);
      const effectiveChange = bodyChanged || metadataChanged;
      let currentGeneratedMetadata = currentDocument.generatedMetadata;
      const nextGeneratedMetadata = () =>
        external
          ? {
              ...currentGeneratedMetadata,
              [external.fieldId]: applyExternalFieldUpdate(external.fieldId, external, timestamp)
            }
          : effectiveChange
            ? outdateGeneratedMetadata(currentGeneratedMetadata)
            : currentGeneratedMetadata;
      let row!: ContentNodeDbResult;
      let revision: MarkdownRevisionDbResult | undefined;
      return write({
        db,
        storage,
        operation: 'update-markdown',
        scope: resolved.kind,
        nodeIds: [node.id],
        storageChanges: bodyChanged
          ? [
              {
                type: 'write',
                workspace: ws,
                storageId: resolved.storageId,
                nodeId: node.id,
                content
              }
            ]
          : [],
        beforePublish: async tx => {
          const latestDocument = await checkMarkdownRevisionBeforePublish(
            tx,
            storage,
            ws,
            node,
            resolved.storageId,
            baseRevision
          );
          currentGeneratedMetadata = latestDocument.generatedMetadata;
        },
        writeDatabase: async tx => {
          row = await tx.project.contentNodes.upsertContentNode({
            id: node.id,
            workspace: ws,
            ...contentNodeScopeFields(resolved),
            parent_id: node.parent_id,
            path: node.path,
            name: nextName,
            type: 'markdown',
            size_bytes: content.length,
            comment_count: 0,
            unresolved_comment_count: 0,
            created_atIfNew: node.created_at,
            updated_at: timestamp,
            created_byIfNew: node.created_by,
            updated_by: authCtx.userId
          });
          revision = await createContentNodeRevision(
            tx,
            ws,
            node.id,
            body,
            nextName,
            authCtx.userId,
            timestamp,
            null,
            nextDocumentTypeId,
            nextMetadata,
            tx
          );
          const effectiveMetadata = await applyDocumentWorkflowSave(tx, {
            workspace: ws,
            nodeId: node.id,
            documentType: nextDocumentType,
            currentMetadata: currentDocument.metadata,
            nextMetadata,
            changeKind,
            isNew: false,
            initiatorUserId: authCtx.userId,
            sourceRevision: revision.revision_number,
            initiationFieldValues
          });
          if (nextDocumentTypeId !== null || Object.keys(effectiveMetadata).length > 0) {
            await tx.document.upsertDocumentMetadata({
              workspace: ws,
              node_id: node.id,
              document_type_id: nextDocumentTypeId ?? null,
              values: effectiveMetadata,
              generated_metadata: nextGeneratedMetadata(),
              updated_at: timestamp
            });
            await tx.document.replaceDocumentLinks(ws, node.id, resolvedMetadata.links);
          } else {
            await tx.document.deleteDocumentMetadata(ws, node.id);
          }
          await tx.document.replaceBodyDocumentLinks(
            ws,
            node.id,
            documentLinkTargetsFromBody(body)
          );
          if (!external && effectiveChange && nextDocumentType) {
            await scheduleMetadataGenerationForDocument(tx, {
              workspace: ws,
              nodeId: node.id,
              documentType: nextDocumentType,
              sourceRevision: revision.revision_number,
              scheduledByUserId: authCtx.userId,
              now: timestamp
            });
          }
          return {
            ...toApiProjectFile(row),
            revision: markdownRevisionToken(
              row,
              revision.revision_number,
              body,
              nextDocumentTypeId,
              effectiveMetadata
            ),
            metadata: effectiveMetadata
          };
        },
        afterCommit: [
          {
            name: 'audit',
            run: tx =>
              writeAudit(tx, {
                userId: authCtx.userId,
                workspace: ws,
                operation: 'update',
                entityType: 'content_node',
                entityId: row.id,
                entityName: row.name,
                changes: computeChanges(extractEntityFields(node), extractEntityFields(row)),
                metadata: {
                  path: row.path,
                  ...(revision
                    ? { revision_id: revision.id, revision_number: revision.revision_number }
                    : {}),
                  ...(external
                    ? {
                        external_kind: external.kind,
                        external_field_id: external.fieldId,
                        source: external.source,
                        status: external.status,
                        requestId: external.requestId ?? null,
                        explanation: external.explanation ?? null,
                        failureNotice: external.failureNotice ?? null
                      }
                    : {})
                }
              })
          }
        ]
      });
    })
  });
};

export const migrateMarkdownContent = async (
  db: DatabaseAdapter,
  storage: StorageAdapter,
  workspace: string,
  nodeId: string,
  baseRevision: string,
  body: string,
  name: string | undefined,
  documentTypeId: string | null,
  metadata: DocumentMetadata,
  event: AuthenticatedEvent,
  changeKind: 'minor' | 'major' = 'major',
  initiationFieldValues?: Record<string, unknown>
): Promise<MarkdownSaveResponse> =>
  saveMarkdownContent(
    db,
    storage,
    workspace,
    nodeId,
    baseRevision,
    body,
    name,
    documentTypeId,
    metadata,
    event,
    undefined,
    true,
    changeKind,
    initiationFieldValues
  );

export const listMarkdownRevisions = async (
  db: DatabaseAdapter,
  workspace: string,
  nodeId: string,
  event: AuthenticatedEvent
): Promise<MarkdownRevisionSummary[]> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to retrieve markdown revisions',
    dbErrorMessages: projectDbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      const node = await db.project.contentNodes.getAnyContentNodeById(ws, nodeId);
      httpAssert.present(node, { status: 404, message: `Markdown document '${nodeId}' not found` });
      httpAssert.true(isMarkdownNode(node), {
        status: 400,
        message: 'Node is not a markdown document'
      });
      await resolveMarkdownNodeScope(db, ws, authCtx, node, 'read');
      const revisions = await db.project.markdownRevisions.listMarkdownRevisions(ws, node.id);
      return revisions.map(toApiMarkdownRevisionSummary);
    }
  });
};

export const listMarkdownWorkflowHistory = async (
  db: DatabaseAdapter,
  workspace: string,
  nodeId: string,
  event: AuthenticatedEvent
) =>
  runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to retrieve document workflow history',
    dbErrorMessages: projectDbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      const node = await db.project.contentNodes.getAnyContentNodeById(ws, nodeId);
      httpAssert.present(node, { status: 404, message: `Markdown document '${nodeId}' not found` });
      httpAssert.true(isMarkdownNode(node), {
        status: 400,
        message: 'Node is not a markdown document'
      });
      await resolveMarkdownNodeScope(db, ws, authCtx, node, 'read');
      const document = await getDocumentState(db, ws, node);
      if (!document.documentType) return [];
      return listDocumentWorkflowHistory(db, ws, nodeId, document.documentType, event);
    }
  });

export const getMarkdownRevision = async (
  db: DatabaseAdapter,
  workspace: string,
  nodeId: string,
  revisionId: string,
  event: AuthenticatedEvent
): Promise<MarkdownRevisionDetail> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to retrieve markdown revision',
    dbErrorMessages: projectDbErrorMessages,
    operation: async ({ ws, authCtx }) => {
      const node = await db.project.contentNodes.getAnyContentNodeById(ws, nodeId);
      httpAssert.present(node, { status: 404, message: `Markdown document '${nodeId}' not found` });
      httpAssert.true(isMarkdownNode(node), {
        status: 400,
        message: 'Node is not a markdown document'
      });
      await resolveMarkdownNodeScope(db, ws, authCtx, node, 'read');
      const revision = await db.project.markdownRevisions.getMarkdownRevision(
        ws,
        node.id,
        revisionId
      );
      httpAssert.present(revision, { status: 404, message: `Revision '${revisionId}' not found` });
      return toApiMarkdownRevisionDetail(revision);
    }
  });
};

export const restoreMarkdownRevision = async (
  db: DatabaseAdapter,
  storage: StorageAdapter,
  workspace: string,
  nodeId: string,
  revisionId: string,
  event: AuthenticatedEvent,
  changeKind: 'minor' | 'major' = 'major',
  initiationFieldValues?: Record<string, unknown>
): Promise<ProjectFile> => {
  return runAuthorizedOperation({
    db: db,
    event: event,
    scope: { kind: 'workspace', workspace: workspace },
    fallback: 'Failed to restore markdown revision',
    dbErrorMessages: projectDbErrorMessages,
    operation: reserveMarkdownNode(nodeId, async ({ ws, authCtx }, write) => {
      const node = await db.project.contentNodes.getAnyContentNodeById(ws, nodeId);
      httpAssert.present(node, {
        status: 404,
        message: `Markdown document '${nodeId}' not found`
      });
      httpAssert.true(isMarkdownNode(node), {
        status: 400,
        message: 'Node is not a markdown document'
      });
      const resolved = await resolveMarkdownNodeScope(db, ws, authCtx, node, 'edit');
      const revision = await db.project.markdownRevisions.getMarkdownRevision(
        ws,
        node.id,
        revisionId
      );
      httpAssert.present(revision, {
        status: 404,
        message: `Revision '${revisionId}' not found`
      });
      const currentDocument = await getDocumentState(db, ws, node);
      const restoredType = revision.document_type_id
        ? await db.document.getDocumentType(ws, revision.document_type_id)
        : null;
      const resolvedMetadata = restoredType
        ? await resolveDocumentMetadata(db, ws, restoredType.fields, revision.metadata, 409)
        : { values: revision.metadata, links: [] };
      if (revision.document_type_id) {
        httpAssert.present(restoredType, {
          status: 409,
          message: 'This revision references an unavailable document type'
        });
        const validation = validateDocumentMetadata(restoredType.fields, resolvedMetadata.values);
        httpAssert.true(validation.errors.length === 0, {
          status: 409,
          message: `Revision requires metadata review: ${validation.errors.join('; ')}`
        });
      }
      const content = Buffer.from(JSON.stringify({ body: revision.body }), 'utf8');
      const timestamp = new Date();
      const nextName = revision.title?.trim() ? revision.title.trim() : node.name;
      const previousBody = readMarkdownBody(await storage.read(ws, resolved.storageId, node.id));
      const baseRevision = await currentMarkdownRevisionToken(
        db,
        ws,
        node,
        previousBody,
        currentDocument
      );
      const effectiveChange =
        previousBody !== revision.body ||
        !metadataEquals(currentDocument.metadata, resolvedMetadata.values);
      let row!: ContentNodeDbResult;
      let restoredRevision: MarkdownRevisionDbResult | undefined;
      await write({
        db,
        storage,
        operation: 'restore-markdown',
        scope: resolved.kind,
        nodeIds: [node.id],
        storageChanges: [
          {
            type: 'write',
            workspace: ws,
            storageId: resolved.storageId,
            nodeId: node.id,
            content
          }
        ],
        beforePublish: async tx => {
          await checkMarkdownRevisionBeforePublish(
            tx,
            storage,
            ws,
            node,
            resolved.storageId,
            baseRevision
          );
        },
        writeDatabase: async tx => {
          row = await tx.project.contentNodes.upsertContentNode({
            id: node.id,
            workspace: ws,
            ...contentNodeScopeFields(resolved),
            parent_id: node.parent_id,
            path: node.path,
            name: nextName,
            type: 'markdown',
            size_bytes: content.length,
            comment_count: node.comment_count,
            unresolved_comment_count: node.unresolved_comment_count,
            created_atIfNew: node.created_at,
            updated_at: timestamp,
            created_byIfNew: node.created_by,
            updated_by: authCtx.userId
          });
          restoredRevision = await createContentNodeRevision(
            tx,
            ws,
            node.id,
            revision.body,
            nextName,
            authCtx.userId,
            timestamp,
            revision.id,
            revision.document_type_id,
            resolvedMetadata.values,
            tx
          );
          const effectiveMetadata = await applyDocumentWorkflowSave(tx, {
            workspace: ws,
            nodeId: node.id,
            documentType: restoredType,
            currentMetadata: currentDocument.metadata,
            nextMetadata: resolvedMetadata.values,
            changeKind,
            isNew: false,
            initiatorUserId: authCtx.userId,
            sourceRevision: restoredRevision.revision_number,
            initiationFieldValues
          });
          if (revision.document_type_id || Object.keys(effectiveMetadata).length > 0) {
            await tx.document.upsertDocumentMetadata({
              workspace: ws,
              node_id: node.id,
              document_type_id: revision.document_type_id,
              values: effectiveMetadata,
              generated_metadata: effectiveChange
                ? outdateGeneratedMetadata(currentDocument.generatedMetadata)
                : currentDocument.generatedMetadata,
              updated_at: timestamp
            });
            await tx.document.replaceDocumentLinks(ws, node.id, resolvedMetadata.links);
          } else {
            await tx.document.deleteDocumentMetadata(ws, node.id);
          }
          await tx.document.replaceBodyDocumentLinks(
            ws,
            node.id,
            documentLinkTargetsFromBody(revision.body)
          );
          if (effectiveChange && restoredType) {
            await scheduleMetadataGenerationForDocument(tx, {
              workspace: ws,
              nodeId: node.id,
              documentType: restoredType,
              sourceRevision: restoredRevision.revision_number,
              scheduledByUserId: authCtx.userId,
              now: timestamp
            });
          }
        },
        afterCommit: [
          {
            name: 'audit',
            run: tx =>
              writeAudit(tx, {
                userId: authCtx.userId,
                workspace: ws,
                operation: 'update',
                entityType: 'content_node',
                entityId: row.id,
                entityName: row.name,
                changes: computeChanges(extractEntityFields(node), extractEntityFields(row)),
                metadata: {
                  path: row.path,
                  ...(restoredRevision
                    ? {
                        revision_id: restoredRevision.id,
                        revision_number: restoredRevision.revision_number
                      }
                    : {}),
                  restored_from_revision_id: revision.id
                }
              })
          }
        ]
      });
      return toApiProjectFile(row);
    })
  });
};
