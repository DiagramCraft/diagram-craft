import { useCallback, useRef, useState } from 'react';
import {
  MARKDOWN_REVISION_CONFLICT,
  type MarkdownContent,
  type MarkdownSaveResponse
} from '@arch-register/api-types/projectMarkdownContract';
import {
  useMigrateMarkdownContent,
  useSaveMarkdownContent,
  useSaveNewMarkdownContent
} from '../../hooks/useMarkdownContent';
import type { ContentScope } from '../../hooks/useContentScope';
import { validateDocMetadata } from './MarkdownPropertiesPanel';
import type { useMarkdownEditorDocumentState } from './useMarkdownEditorDocumentState';
import type { useMarkdownEditorTransitions } from './useMarkdownEditorTransitions';
import type { useMarkdownCloseFlow } from './useMarkdownCloseFlow';
import type { MarkdownSaveIntent } from './MarkdownChangeImpactDialog';
import { ApiError, getErrorMessage } from '../../lib/http';
import { orpcClient } from '../../lib/orpcClient';

type MarkdownEditorDocument = ReturnType<typeof useMarkdownEditorDocumentState>;
type MarkdownEditorTransitions = ReturnType<typeof useMarkdownEditorTransitions>;
type MarkdownEditorCloseFlow = Pick<ReturnType<typeof useMarkdownCloseFlow>, 'clearCloseSummary'>;

type MarkdownEditorDiagramSaveState = {
  hasPendingDiagramChanges: boolean;
  rotateDiagramSession: () => void;
};

export type MarkdownEditorSaveWorkflowOptions = {
  context: {
    workspaceSlug: string;
    nodeId: string;
    isDraft: boolean;
    isReadOnly: boolean;
    contentScope: ContentScope;
    draftFolder?: string;
  };
  document: MarkdownEditorDocument;
  diagram: MarkdownEditorDiagramSaveState;
  close: MarkdownEditorCloseFlow;
  transitions: MarkdownEditorTransitions;
};

// True when the document's type has changed since it was loaded, so saving must go through the
// migration mutation (which handles re-deriving fields for the new type) rather than a plain save.
export const needsMigration = (
  documentTypeId: string | null,
  currentDocumentTypeId: string | null
): boolean => documentTypeId !== currentDocumentTypeId;

export type SaveAction =
  | { kind: 'noop' }
  | { kind: 'rotate-diagram' }
  | { kind: 'save-draft' }
  | { kind: 'request-existing-save' };

// Mirrors handleSave's branching: what should happen when the user triggers a save, without
// closing the editor.
export const decideSaveAction = (params: {
  isDraft: boolean;
  isReadOnly: boolean;
  isDirty: boolean;
  hasPendingDiagramChanges: boolean;
  isSavingDraft: boolean;
}): SaveAction => {
  if (params.isDraft) return params.isSavingDraft ? { kind: 'noop' } : { kind: 'save-draft' };
  if (params.isReadOnly) return { kind: 'noop' };
  if (!params.isDirty) {
    return params.hasPendingDiagramChanges ? { kind: 'rotate-diagram' } : { kind: 'noop' };
  }
  return { kind: 'request-existing-save' };
};

export type SaveAndCloseAction =
  | { kind: 'noop' }
  | { kind: 'save-draft' }
  | { kind: 'finalize-exit' }
  | { kind: 'request-existing-save' };

// Mirrors handleSaveAndClose's branching: what should happen when the user triggers a save that
// also closes the editor.
export const decideSaveAndCloseAction = (params: {
  isDraft: boolean;
  isReadOnly: boolean;
  isDirty: boolean;
  isSavingDraft: boolean;
}): SaveAndCloseAction => {
  if (params.isDraft) return params.isSavingDraft ? { kind: 'noop' } : { kind: 'save-draft' };
  if (params.isReadOnly) return { kind: 'finalize-exit' };
  return params.isDirty ? { kind: 'request-existing-save' } : { kind: 'finalize-exit' };
};

export const useMarkdownEditorSaveWorkflow = ({
  context,
  document,
  diagram,
  close,
  transitions
}: MarkdownEditorSaveWorkflowOptions) => {
  const saveMutation = useSaveMarkdownContent(context.contentScope, context.nodeId);
  const migrateMutation = useMigrateMarkdownContent(context.contentScope, context.nodeId);
  const saveNewMutation = useSaveNewMarkdownContent(context.contentScope);

  const [changeKind, setChangeKind] = useState<'minor' | 'major'>('minor');
  const [pendingSaveIntent, setPendingSaveIntent] = useState<MarkdownSaveIntent | null>(null);
  const [initiationFieldValues, setInitiationFieldValues] = useState<Record<string, unknown>>({});
  const [attemptedSave, setAttemptedSave] = useState(false);
  const [draftSaveError, setDraftSaveError] = useState<string | null>(null);
  const [isSavingExisting, setIsSavingExisting] = useState(false);
  const savingExistingRef = useRef(false);

  const [existingSaveError, setExistingSaveError] = useState<{
    key: string;
    version: number;
    message: string;
  }>();
  const [conflict, setConflict] = useState<{
    key: string;
    version: number;
    latest?: MarkdownContent;
    loading?: boolean;
    error?: string;
  }>();
  const documentKey = `${context.workspaceSlug}/${context.nodeId}`;
  const currentConflict =
    conflict?.key === documentKey && document.isCurrentSubmission(conflict.version)
      ? conflict
      : undefined;

  const compareWithLatest = useCallback(async () => {
    if (!currentConflict || currentConflict.loading) return;
    const version = document.version;
    setConflict({ key: documentKey, version, loading: true });
    try {
      const latest = await orpcClient.projects.getMarkdownContent({
        params: { workspace: context.workspaceSlug, nodeId: context.nodeId }
      });
      if (document.isCurrentSubmission(version)) setConflict({ key: documentKey, version, latest });
    } catch (error) {
      if (document.isCurrentSubmission(version)) {
        setConflict({
          key: documentKey,
          version,
          error: getErrorMessage(error, 'Unable to load the latest version')
        });
      }
    }
  }, [context.nodeId, context.workspaceSlug, currentConflict, document, documentKey]);

  const acceptReviewedDraft = useCallback(() => {
    const latest = currentConflict?.latest;
    if (!latest) return;
    document.adoptReviewedBase({
      revision: latest.revision,
      documentTypeId: latest.document_type_id
    });
    setConflict(undefined);
  }, [currentConflict, document]);

  const completeExistingSave = useCallback(
    async (kind: 'minor' | 'major', closeAfterSave: boolean) => {
      if (savingExistingRef.current || currentConflict || !document.base) return;
      const submittedVersion = document.version;
      const input = {
        base_revision: document.base.revision,
        body: document.body,
        name: document.headingTitle ?? undefined,
        document_type_id: document.documentTypeId,
        metadata: document.metadata,
        change_kind: kind,
        initiation_fields: initiationFieldValues
      };
      savingExistingRef.current = true;
      setIsSavingExisting(true);
      setExistingSaveError(undefined);
      try {
        let saved: MarkdownSaveResponse;
        try {
          saved = needsMigration(document.documentTypeId, document.base.documentTypeId)
            ? await migrateMutation.mutateAsync(input)
            : await saveMutation.mutateAsync(input);
        } catch (error) {
          if (!document.isCurrentSubmission(submittedVersion)) return;
          if (
            error instanceof ApiError &&
            error.status === 409 &&
            (error.data as { reason?: unknown } | undefined)?.reason === MARKDOWN_REVISION_CONFLICT
          ) {
            setConflict({ key: documentKey, version: submittedVersion });
          } else {
            setExistingSaveError({
              key: documentKey,
              version: submittedVersion,
              message: getErrorMessage(error, 'Unable to save document')
            });
          }
          return;
        }
        if (
          !document.acknowledgeSave(
            submittedVersion,
            { revision: saved.revision, documentTypeId: input.document_type_id },
            input.metadata,
            saved.metadata
          )
        ) {
          return;
        }
        setAttemptedSave(false);

        close.clearCloseSummary();
        if (closeAfterSave) {
          transitions.finalizeExit();
        } else {
          diagram.rotateDiagramSession();
        }
      } finally {
        savingExistingRef.current = false;
        setIsSavingExisting(false);
      }
    },
    [
      close,
      currentConflict,
      diagram,
      document,
      documentKey,
      initiationFieldValues,
      migrateMutation,
      saveMutation,
      transitions
    ]
  );

  const validateExistingSave = useCallback(() => {
    if (
      Object.keys(validateDocMetadata(document.documentFields, document.metadata).errors).length > 0
    ) {
      setAttemptedSave(true);
      return false;
    }
    return true;
  }, [document.documentFields, document.metadata]);

  const requestExistingSave = useCallback(
    async (intent: MarkdownSaveIntent) => {
      if (!validateExistingSave()) return;
      if (document.workflowEnabled) {
        setPendingSaveIntent(intent);
        return;
      }
      await completeExistingSave('minor', intent === 'save-and-close');
    },
    [completeExistingSave, document.workflowEnabled, validateExistingSave]
  );

  const handleChangeImpactCancel = useCallback(() => {
    setPendingSaveIntent(null);
    setChangeKind('minor');
  }, []);

  const handleChangeImpactConfirm = useCallback(async () => {
    const intent = pendingSaveIntent;
    if (!intent) return;
    setPendingSaveIntent(null);
    const kind = changeKind;
    setChangeKind('minor');
    await completeExistingSave(kind, intent === 'save-and-close');
  }, [changeKind, completeExistingSave, pendingSaveIntent]);

  const saveDraftDocument = useCallback(async () => {
    const title = document.resolvedTitle.trim();
    if (!title) return null;
    setDraftSaveError(null);
    try {
      return await saveNewMutation.mutateAsync({
        name: title,
        folder: context.draftFolder,
        body: document.body,
        document_type_id: document.documentTypeId,
        metadata: document.metadata
      });
    } catch (cause) {
      setDraftSaveError(getErrorMessage(cause, 'Unable to save document'));
      return null;
    }
  }, [context.draftFolder, document, saveNewMutation]);

  const handleSave = useCallback(async () => {
    if (savingExistingRef.current) return;
    const action = decideSaveAction({
      isDraft: context.isDraft,
      isReadOnly: context.isReadOnly,
      isDirty: document.dirty,
      hasPendingDiagramChanges: diagram.hasPendingDiagramChanges,
      isSavingDraft: saveNewMutation.isPending
    });
    switch (action.kind) {
      case 'noop':
        return;
      case 'save-draft': {
        const savedFile = await saveDraftDocument();
        if (!savedFile) return;
        document.markClean();
        transitions.finalizeSavedDraft(savedFile);
        return;
      }
      case 'rotate-diagram':
        diagram.rotateDiagramSession();
        close.clearCloseSummary();
        return;
      case 'request-existing-save':
        await requestExistingSave('save');
        return;
    }
  }, [
    close,
    context.isDraft,
    context.isReadOnly,
    diagram,
    document,
    requestExistingSave,
    saveDraftDocument,
    saveNewMutation.isPending,
    transitions
  ]);

  const handleSaveAndClose = useCallback(async () => {
    if (savingExistingRef.current) return;
    const action = decideSaveAndCloseAction({
      isDraft: context.isDraft,
      isReadOnly: context.isReadOnly,
      isDirty: document.dirty,
      isSavingDraft: saveNewMutation.isPending
    });
    switch (action.kind) {
      case 'noop':
        return;
      case 'save-draft': {
        const savedFile = await saveDraftDocument();
        if (!savedFile) return;
        document.markClean();
        transitions.finalizeBack();
        return;
      }
      case 'finalize-exit':
        close.clearCloseSummary();
        transitions.finalizeExit();
        return;
      case 'request-existing-save':
        await requestExistingSave('save-and-close');
        return;
    }
  }, [
    close,
    context.isDraft,
    context.isReadOnly,
    document.dirty,
    document.markClean,
    requestExistingSave,
    saveDraftDocument,
    saveNewMutation.isPending,
    transitions
  ]);

  return {
    dirty: document.dirty,
    isSavingExisting,
    hasUnsavedChanges: document.dirty || diagram.hasPendingDiagramChanges,
    attemptedSave,
    draftSaveError,
    existingSaveError:
      existingSaveError?.key === documentKey &&
      document.dirty &&
      document.isCurrentSubmission(existingSaveError.version)
        ? existingSaveError.message
        : undefined,
    conflict: currentConflict,
    compareWithLatest,
    acceptReviewedDraft,
    onSave: handleSave,
    onSaveAndClose: handleSaveAndClose,
    onDraftClose: transitions.finalizeBack,
    workflow: {
      pendingSaveIntent,
      changeKind,
      initiationFields: document.documentInitiationFields,
      initiationFieldValues,
      setChangeKind,
      setInitiationFieldValues,
      cancel: handleChangeImpactCancel,
      confirm: handleChangeImpactConfirm
    }
  };
};
