import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  buildMarkdownCloseImpactSummary,
  getMarkdownDiagramSessionRecords,
  hashDiagramContent,
  removeMarkdownDiagramSessionRecord,
  type DiagramSessionRecord,
  type MarkdownCloseImpactSummary
} from './markdownDiagramSession';

// Owns the "close the editor" decision: whether pending diagram edits need a confirmation
// dialog, and what happens to them (keep vs. revert) when the user chooses.
export const useMarkdownCloseFlow = (params: {
  dirty: boolean;
  hasPendingDiagramChanges: boolean;
  savedBody: string;
  sessionId: string;
  createdDiagramsRef: MutableRefObject<DiagramSessionRecord[]>;
  loadDiagramContentByPath: (path: string) => Promise<unknown>;
  saveDiagramContentByPath: (path: string, content: Record<string, unknown>) => Promise<void>;
  refreshDiagramPreviewCaches: (diagramIds: string[]) => Promise<void>;
  deleteAttachment: (path: string) => Promise<unknown>;
  documentId: string;
  transitionKey: string;
  onFinalize: () => boolean | void;
}) => {
  const {
    dirty,
    hasPendingDiagramChanges,
    savedBody,
    sessionId,
    createdDiagramsRef,
    loadDiagramContentByPath,
    saveDiagramContentByPath,
    refreshDiagramPreviewCaches,
    deleteAttachment,
    documentId,
    transitionKey,
    onFinalize
  } = params;

  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeSummary, setCloseSummary] = useState<MarkdownCloseImpactSummary | null>(null);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [isClosing, setIsClosing] = useState(false);
  const transitionRef = useRef({ key: transitionKey, buildingSummary: false, finalizing: false });
  const cleanupRef = useRef({
    documentId,
    sessionId,
    previewIds: new Set<string>(),
    running: false
  });

  useEffect(() => {
    const cleanup = cleanupRef.current;
    const sessionChanged = cleanup.documentId !== documentId || cleanup.sessionId !== sessionId;
    if (sessionChanged) {
      cleanupRef.current = { documentId, sessionId, previewIds: new Set(), running: false };
      setIsClosing(false);
    }
    if (!sessionChanged && transitionRef.current.key === transitionKey) return;
    transitionRef.current = { key: transitionKey, buildingSummary: false, finalizing: false };
    setCloseDialogOpen(false);
    setCloseSummary(null);
    setCloseError(null);
  }, [documentId, sessionId, transitionKey]);

  const clearCloseSummary = useCallback(() => setCloseSummary(null), []);

  const finalizeClose = useCallback(() => {
    const transition = transitionRef.current;
    if (transition.finalizing) return;
    transition.finalizing = true;
    try {
      onFinalize();
      setCloseDialogOpen(false);
      setCloseSummary(null);
      setCloseError(null);
    } catch (cause) {
      transition.finalizing = false;
      throw cause;
    }
  }, [onFinalize]);

  const buildCloseSummary = useCallback(async () => {
    const records = getMarkdownDiagramSessionRecords(sessionId);
    const currentContentHashes = Object.fromEntries(
      await Promise.all(
        records
          .filter(record => 'originalContent' in record && !!record.lastSavedContentHash)
          .map(async record => {
            try {
              const content = await loadDiagramContentByPath(record.path);
              return [record.diagramId, hashDiagramContent(JSON.stringify(content))] as const;
            } catch {
              return [record.diagramId, undefined] as const;
            }
          })
      )
    );

    return buildMarkdownCloseImpactSummary({
      createdDiagrams: createdDiagramsRef.current,
      records,
      savedBody,
      currentContentHashes
    });
  }, [createdDiagramsRef, loadDiagramContentByPath, savedBody, sessionId]);

  const handleClose = useCallback(async () => {
    const transition = transitionRef.current;
    const cleanup = cleanupRef.current;
    if (transition.finalizing || transition.buildingSummary || closeDialogOpen || cleanup.running) {
      return;
    }
    if (!dirty && !hasPendingDiagramChanges && !cleanup.previewIds.size) {
      finalizeClose();
      return;
    }

    transition.buildingSummary = true;
    try {
      const summary = await buildCloseSummary();
      if (transitionRef.current !== transition || transition.finalizing) return;
      setCloseSummary(summary);
      setCloseDialogOpen(true);
    } finally {
      transition.buildingSummary = false;
    }
  }, [buildCloseSummary, closeDialogOpen, dirty, finalizeClose, hasPendingDiagramChanges]);

  const handleCancelClose = useCallback(() => {
    if (cleanupRef.current.running) return;
    setCloseDialogOpen(false);
    setCloseSummary(null);
    setCloseError(null);
  }, []);

  const handleConfirmClose = useCallback(
    async (diagramIds: string[]) => {
      const transition = transitionRef.current;
      const cleanup = cleanupRef.current;
      if (!closeSummary || transition.finalizing || cleanup.running) return;

      cleanup.running = true;
      setIsClosing(true);
      setCloseError(null);
      try {
        const recordsById = new Map(
          getMarkdownDiagramSessionRecords(sessionId).map(record => [record.diagramId, record])
        );
        for (const diagramId of recordsById.keys()) cleanup.previewIds.add(diagramId);

        for (const diagram of closeSummary.createdDiagramsToDelete) {
          await deleteAttachment(diagram.path);
          if (cleanupRef.current !== cleanup) return;
          cleanup.previewIds.add(diagram.id);
          createdDiagramsRef.current = createdDiagramsRef.current.filter(
            item => item.id !== diagram.id
          );
          removeMarkdownDiagramSessionRecord(sessionId, diagram.id);
          if (transitionRef.current !== transition) return;
          setCloseSummary(
            current =>
              current && {
                ...current,
                createdDiagramsToDelete: current.createdDiagramsToDelete.filter(
                  item => item.id !== diagram.id
                )
              }
          );
        }

        for (const diagram of closeSummary.revertableDiagrams.filter(diagram =>
          diagramIds.includes(diagram.diagramId)
        )) {
          const record = recordsById.get(diagram.diagramId);
          if (!record || !('originalContent' in record)) continue;
          await saveDiagramContentByPath(
            record.path,
            JSON.parse(record.originalContent) as Record<string, unknown>
          );
          if (cleanupRef.current !== cleanup) return;
          removeMarkdownDiagramSessionRecord(sessionId, diagram.diagramId);
          if (transitionRef.current !== transition) return;
          setCloseSummary(
            current =>
              current && {
                ...current,
                revertableDiagrams: current.revertableDiagrams.filter(
                  item => item.diagramId !== diagram.diagramId
                )
              }
          );
        }

        await refreshDiagramPreviewCaches([...cleanup.previewIds]);
        cleanup.previewIds.clear();
        if (transitionRef.current === transition) finalizeClose();
      } catch (cause) {
        if (transitionRef.current !== transition) return;
        setCloseError(
          cause instanceof Error && cause.message.trim()
            ? cause.message
            : 'Unable to close the editor. Try again.'
        );
      } finally {
        cleanup.running = false;
        if (cleanupRef.current === cleanup) setIsClosing(false);
      }
    },
    [
      closeSummary,
      createdDiagramsRef,
      deleteAttachment,
      finalizeClose,
      refreshDiagramPreviewCaches,
      saveDiagramContentByPath,
      sessionId
    ]
  );

  return {
    closeDialogOpen,
    closeSummary,
    closeError,
    isClosing,
    clearCloseSummary,
    handleClose,
    handleCancelClose,
    handleConfirmClose
  };
};
