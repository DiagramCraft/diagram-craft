import { useCallback, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { newid } from '@diagram-craft/utils/id';
import { orpcClient } from '../../lib/orpcClient';
import { invalidateContentFileQueries } from '../../queries/content';
import {
  clearMarkdownDiagramSession,
  getMarkdownDiagramSession,
  rememberCreatedMarkdownDiagram,
  type DiagramSessionRecord
} from './markdownDiagramSession';

export const useMarkdownDiagramSessionTracking = (params: {
  workspaceSlug: string;
  projectId?: string;
  entityId?: string;
  initialSessionId: string;
  onSessionIdChange: (sessionId: string) => void;
}) => {
  const { workspaceSlug, projectId, entityId, initialSessionId, onSessionIdChange } = params;
  const queryClient = useQueryClient();
  const sessionIdRef = useRef(initialSessionId);

  const trackCreatedDiagram = useCallback((record: DiagramSessionRecord) => {
    rememberCreatedMarkdownDiagram(sessionIdRef.current, record);
  }, []);

  const { createdDiagrams, rollbackRecords } = getMarkdownDiagramSession(sessionIdRef.current);
  const hasPendingDiagramChanges =
    createdDiagrams.length > 0 || rollbackRecords.some(record => !!record.lastSavedContentHash);

  const clearDiagramSessionState = useCallback(() => {
    clearMarkdownDiagramSession(sessionIdRef.current);
  }, []);

  const rotateDiagramSession = useCallback(() => {
    clearMarkdownDiagramSession(sessionIdRef.current);
    sessionIdRef.current = newid();
    onSessionIdChange(sessionIdRef.current);
  }, [onSessionIdChange]);

  const resetForNewDocument = useCallback(() => {
    clearMarkdownDiagramSession(sessionIdRef.current);
    sessionIdRef.current = newid();
  }, []);

  const loadDiagramContentByPath = useCallback(
    async (path: string) => {
      if (!projectId && !entityId) {
        return await orpcClient.projects.getWorkspaceFileContent({
          params: { workspace: workspaceSlug },
          query: { path }
        });
      }

      return await orpcClient.projects.getFileContent({
        params: { workspace: workspaceSlug, id: projectId ?? entityId ?? '' },
        query: { path }
      });
    },
    [entityId, projectId, workspaceSlug]
  );

  const saveDiagramContentByPath = useCallback(
    async (path: string, content: Record<string, unknown>) => {
      if (!projectId && !entityId) {
        await orpcClient.projects.saveWorkspaceFile({
          params: { workspace: workspaceSlug },
          query: { path },
          body: content
        });
        return;
      }

      await orpcClient.projects.saveFile({
        params: { workspace: workspaceSlug, id: projectId ?? entityId ?? '' },
        query: { path },
        body: content
      });
    },
    [entityId, projectId, workspaceSlug]
  );

  const refreshDiagramPreviewCaches = useCallback(
    async (diagramIds: string[]) => {
      await Promise.all(
        diagramIds.map(diagramId =>
          invalidateContentFileQueries(queryClient, workspaceSlug, diagramId)
        )
      );
    },
    [queryClient, workspaceSlug]
  );

  return {
    sessionId: sessionIdRef.current,
    trackCreatedDiagram,
    hasPendingDiagramChanges,
    clearDiagramSessionState,
    rotateDiagramSession,
    resetForNewDocument,
    loadDiagramContentByPath,
    saveDiagramContentByPath,
    refreshDiagramPreviewCaches
  };
};
