import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import type {
  DocumentGeneratedMetadata,
  DocumentMetadata,
  DocumentTemplate,
  DocumentType
} from '@arch-register/api-types/documentContract';
import type { GovernanceInitiationField } from '@arch-register/api-types/governanceInitiationFields';
import type { GovernanceWorkflowConfigRow } from '@arch-register/api-types/governanceWorkflowConfigContract';
import type { WorkspaceEnum } from '@arch-register/api-types/enumContract';
import type { MarkdownContent } from '@arch-register/api-types/projectMarkdownContract';
import { extractFirstHeadingTitle } from './preview/markdownTitle';
import { hasWorkflowFields } from './markdownChangeImpact';

type MetadataValue = string | number | boolean | string[] | null | undefined;

type MarkdownBase = { revision: string; documentTypeId: string | null };

type MarkdownEditorDocumentState = {
  base: MarkdownBase | null;
  body: string;
  documentTypeId: string | null;
  metadata: DocumentMetadata;
  generatedMetadata: DocumentGeneratedMetadata;
  dirty: boolean;
  version: number;
};

type DraftChange =
  | { type: 'reset' }
  | { type: 'set-body'; body: string }
  | { type: 'set-document-type'; documentTypeId: string | null }
  | { type: 'set-metadata'; fieldId: string; value: MetadataValue };

type MarkdownEditorDocumentAction =
  | (DraftChange & { version: number })
  | {
      type: 'hydrate';
      base?: MarkdownBase;
      body: string;
      documentTypeId: string | null;
      metadata: DocumentMetadata;
      generatedMetadata: DocumentGeneratedMetadata;
      dirty: boolean;
      version?: number;
      backgroundRefresh?: boolean;
    }
  | {
      type: 'acknowledge-save';
      version: number;
      base: MarkdownBase;
      submittedMetadata: DocumentMetadata;
      savedMetadata: DocumentMetadata;
    }
  | { type: 'use-reviewed-draft'; base: MarkdownBase }
  | { type: 'mark-clean' };

export const emptyDocumentState = (): MarkdownEditorDocumentState => ({
  base: null,
  body: '',
  documentTypeId: null,
  metadata: {},
  generatedMetadata: {},
  dirty: false,
  version: 0
});

export const createInitialDocumentState = (
  isDraft: boolean,
  draftType: string | null
): MarkdownEditorDocumentState => ({
  ...emptyDocumentState(),
  documentTypeId: isDraft ? draftType : null,
  dirty: isDraft
});

export const reduceDocumentState = (
  state: MarkdownEditorDocumentState,
  action: MarkdownEditorDocumentAction
): MarkdownEditorDocumentState => {
  switch (action.type) {
    case 'reset':
      return { ...emptyDocumentState(), version: action.version };
    case 'hydrate':
      if (action.backgroundRefresh && state.dirty) return state;
      return {
        base: action.base ?? null,
        body: action.body,
        documentTypeId: action.documentTypeId,
        metadata: action.metadata,
        generatedMetadata: action.generatedMetadata,
        dirty: action.dirty,
        version: action.version ?? state.version
      };
    case 'set-body':
      return { ...state, body: action.body, dirty: true, version: action.version };
    case 'set-document-type':
      return {
        ...state,
        documentTypeId: action.documentTypeId,
        dirty: true,
        version: action.version
      };
    case 'set-metadata': {
      if (action.value === undefined) {
        const metadata = { ...state.metadata };
        delete metadata[action.fieldId];
        return { ...state, metadata, dirty: true, version: action.version };
      }

      return {
        ...state,
        metadata: { ...state.metadata, [action.fieldId]: action.value },
        dirty: true,
        version: action.version
      };
    }
    case 'acknowledge-save': {
      if (!state.base) return state;
      const dirty = state.version !== action.version;
      let metadata = state.metadata;
      if (state.documentTypeId === action.base.documentTypeId) {
        metadata = { ...action.savedMetadata };
        const keys = new Set([
          ...Object.keys(action.submittedMetadata),
          ...Object.keys(state.metadata)
        ]);
        for (const key of keys) {
          if (JSON.stringify(state.metadata[key]) === JSON.stringify(action.submittedMetadata[key]))
            continue;
          const value = state.metadata[key];
          if (value === undefined) delete metadata[key];
          else metadata[key] = value;
        }
      }
      return { ...state, base: action.base, dirty, metadata };
    }
    case 'use-reviewed-draft':
      return { ...state, base: action.base };
    case 'mark-clean':
      return { ...state, dirty: false };
  }
};

// A background refetch of the server document must not clobber unsaved local edits — the first
// hydration after a node loads always applies, but every subsequent one is skipped while the
// document is dirty.
export const shouldApplyServerRefresh = (params: {
  initialized: boolean;
  dirty: boolean;
}): boolean => !params.initialized || !params.dirty;

export type MarkdownEditorDocumentStateOptions = {
  workspaceSlug: string;
  nodeId: string;
  isDraft: boolean;
  data: MarkdownContent | undefined;
  documentTitle: string;
  draft: {
    name: string;
    type: string | null;
    template: string | null;
    templates: DocumentTemplate[];
    templatesLoading: boolean;
  };
  documentTypes: DocumentType[];
  documentTypesLoading: boolean;
  governanceWorkflowConfig: { configs: GovernanceWorkflowConfigRow[] } | undefined;
  workspaceEnums: WorkspaceEnum[];
};

export const useMarkdownEditorDocumentState = ({
  workspaceSlug,
  nodeId,
  isDraft,
  data,
  documentTitle,
  draft,
  documentTypes,
  documentTypesLoading,
  governanceWorkflowConfig,
  workspaceEnums
}: MarkdownEditorDocumentStateOptions) => {
  const [state, dispatch] = useReducer(
    reduceDocumentState,
    createInitialDocumentState(isDraft, draft.type)
  );
  const initializedRef = useRef(false);
  const activeRef = useRef(false);
  const currentVersionRef = useRef(0);
  const resetVersionRef = useRef(0);
  const documentKey = `${workspaceSlug}/${nodeId}`;
  const previousDocumentKeyRef = useRef(documentKey);

  // The ref tracks edits as they are queued. The reducer version travels with the rendered draft.
  const advanceVersion = useCallback(() => {
    currentVersionRef.current += 1;
    return currentVersionRef.current;
  }, []);
  const changeDraft = useCallback(
    (action: DraftChange) => {
      const version = advanceVersion();
      if (action.type === 'reset') resetVersionRef.current = version;
      dispatch({ ...action, version });
    },
    [advanceVersion]
  );

  useLayoutEffect(() => {
    activeRef.current = true;
    if (previousDocumentKeyRef.current !== documentKey) {
      previousDocumentKeyRef.current = documentKey;
      initializedRef.current = false;
      changeDraft({ type: 'reset' });
    }
    return () => {
      activeRef.current = false;
    };
  }, [changeDraft, documentKey]);

  useEffect(() => {
    if (isDraft || !data) return;
    const wasInitialized = initializedRef.current;
    if (!shouldApplyServerRefresh({ initialized: wasInitialized, dirty: state.dirty })) return;

    dispatch({
      type: 'hydrate',
      base: { revision: data.revision, documentTypeId: data.document_type_id },
      body: data.body,
      documentTypeId: data.document_type_id,
      metadata: data.metadata,
      generatedMetadata: data.generated_metadata ?? {},
      dirty: false,
      backgroundRefresh: wasInitialized
    });
    if (!wasInitialized) initializedRef.current = true;
  }, [data, isDraft, state.dirty]);

  useEffect(() => {
    if (!isDraft || initializedRef.current || documentTypesLoading || draft.templatesLoading) {
      return;
    }

    const template = draft.templates.find(item => item.id === draft.template);
    dispatch({
      type: 'hydrate',
      body: template ? template.body.split('{{title}}').join(draft.name) : '',
      documentTypeId: template?.document_type_id ?? draft.type,
      metadata: template?.metadata_defaults ?? {},
      generatedMetadata: {},
      dirty: true
    });
    initializedRef.current = true;
  }, [documentTypesLoading, draft, isDraft]);

  const headingTitle = useMemo(() => extractFirstHeadingTitle(state.body), [state.body]);
  const resolvedTitle = headingTitle ?? documentTitle;
  const toc = useMemo(
    () => state.body.match(/^## .+$/gm)?.map(line => line.slice(3).trim()) ?? [],
    [state.body]
  );
  const readTime = useMemo(
    () => Math.max(1, Math.round(state.body.split(/\s+/).filter(Boolean).length / 200)),
    [state.body]
  );
  const availableDocumentTypes = useMemo(() => {
    if (!data?.document_type || documentTypes.some(type => type.id === data.document_type?.id)) {
      return documentTypes;
    }
    return [...documentTypes, data.document_type];
  }, [data?.document_type, documentTypes]);
  const selectedDocumentType = state.documentTypeId
    ? (availableDocumentTypes.find(type => type.id === state.documentTypeId) ?? null)
    : null;
  const documentFields =
    state.documentTypeId == null
      ? []
      : (selectedDocumentType?.fields ?? data?.available_fields ?? []);
  const workflowEnabled = hasWorkflowFields(documentFields);
  const documentInitiationFields = useMemo<GovernanceInitiationField[]>(() => {
    if (!state.documentTypeId) return [];
    const seen = new Set<string>();
    return (governanceWorkflowConfig?.configs ?? [])
      .filter(
        row =>
          row.case_kind === 'document.status' &&
          row.case_subkinds.some(subkind => subkind.startsWith(`${state.documentTypeId}:`))
      )
      .flatMap(row => row.config.initiationFields ?? [])
      .map(field =>
        field.type === 'enum' && !field.options && field.enumId
          ? {
              ...field,
              options: workspaceEnums.find(item => item.id === field.enumId)?.options ?? []
            }
          : field
      )
      .filter(field => {
        if (seen.has(field.id)) return false;
        seen.add(field.id);
        return true;
      });
  }, [governanceWorkflowConfig?.configs, state.documentTypeId, workspaceEnums]);

  const onChange = useCallback(
    (body: string) => changeDraft({ type: 'set-body', body }),
    [changeDraft]
  );
  const onDocumentTypeChange = useCallback(
    (documentTypeId: string | null) => changeDraft({ type: 'set-document-type', documentTypeId }),
    [changeDraft]
  );
  const onMetadataChange = useCallback(
    (fieldId: string, value: MetadataValue) =>
      changeDraft({ type: 'set-metadata', fieldId, value }),
    [changeDraft]
  );

  const isCurrentSubmission = useCallback(
    (version: number) => activeRef.current && version >= resetVersionRef.current,
    []
  );

  const acknowledgeSave = useCallback(
    (
      version: number,
      base: MarkdownBase,
      submittedMetadata: DocumentMetadata,
      savedMetadata: DocumentMetadata
    ) => {
      if (!isCurrentSubmission(version)) return false;
      dispatch({ type: 'acknowledge-save', version, base, submittedMetadata, savedMetadata });
      return currentVersionRef.current === version;
    },
    [isCurrentSubmission]
  );

  const adoptReviewedBase = useCallback((base: MarkdownBase) => {
    dispatch({ type: 'use-reviewed-draft', base });
  }, []);

  const markClean = useCallback(() => {
    dispatch({ type: 'mark-clean' });
  }, []);

  const resetToSaved = useCallback(() => {
    if (!data) {
      changeDraft({ type: 'reset' });
      return;
    }

    resetVersionRef.current = advanceVersion();
    dispatch({
      type: 'hydrate',
      base: { revision: data.revision, documentTypeId: data.document_type_id },
      body: data.body,
      documentTypeId: data.document_type_id,
      metadata: data.metadata,
      generatedMetadata: data.generated_metadata ?? {},
      dirty: false,
      version: resetVersionRef.current
    });
  }, [advanceVersion, changeDraft, data]);

  return {
    base: state.base,
    body: state.body,
    documentTypeId: state.documentTypeId,
    metadata: state.metadata,
    generatedMetadata: state.generatedMetadata,
    dirty: state.dirty,
    version: state.version,
    resolvedTitle,
    toc,
    readTime,
    headingTitle,
    availableDocumentTypes,
    selectedDocumentType,
    documentFields,
    workflowEnabled,
    documentInitiationFields,
    workflow: data?.workflow,
    onChange,
    onDocumentTypeChange,
    onMetadataChange,
    acknowledgeSave,
    isCurrentSubmission,
    adoptReviewedBase,
    markClean,
    resetToSaved
  };
};
