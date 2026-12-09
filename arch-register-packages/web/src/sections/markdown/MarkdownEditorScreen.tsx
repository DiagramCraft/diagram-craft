import { useCallback, useEffect, useMemo, useState } from 'react';
import { Dialog } from '@diagram-craft/app-components/Dialog';
import { useOpenDiagram } from '../diagram/useOpenDiagram';
import { useLocation, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import type { MarkdownSearchParams } from '../../routes/searchParams';
import type { ProjectFile } from '@arch-register/api-types/projectContentContract';
import type { ContentScope } from '../../hooks/useContentScope';
import { useMarkdownContent, useMarkdownRevisions } from '../../hooks/useMarkdownContent';
import { useDocumentTemplates, useDocumentTypes } from '../../hooks/useDocuments';
import { useGovernanceWorkflowConfig } from '../../hooks/useGovernanceWorkflowConfig';
import { useEnums } from '../../hooks/useEnums';
import { useWikiComments } from '../../hooks/useWikiComments';
import { useMarkdownDocumentScope } from './useMarkdownDocumentScope';
import { useMarkdownDiagramSessionTracking } from './useMarkdownDiagramSessionTracking';
import { MarkdownDiagramSessionContext } from './MarkdownDiagramSessionContext';
import { MdxContext } from './MdxContext';
import { MarkdownEditorContent } from './MarkdownEditorContent';
import { MarkdownEditorDialogs } from './MarkdownEditorDialogs';
import {
  asEntityPublicId,
  asProjectPublicId,
  entityDetailRoute,
  entityDiagramRoute,
  entityMarkdownRoute,
  projectDetailRoute,
  projectDiagramRoute,
  projectMarkdownRoute,
  workspaceMarkdownRoute,
  projectContentFolderRoute,
  entityContentFolderRoute,
  workspaceContentFolderRoute
} from '../../routes/publicObjectRoutes';
import { markdownPageRef, parentPath } from '../../lib/contentPath';
import { useWikiNodeId } from '../../hooks/useWikiNodeId';
import { applicationWorkspacePath } from '../../lib/applicationApi';
import { downloadUrl } from '../../lib/browserDownload';
import { LoadingState } from '../../components/LoadingState';
import styles from './MarkdownEditorScreen.module.css';
import {
  useMarkdownEditorController,
  type MarkdownEditorSearchUpdate
} from './useMarkdownEditorController';
import { newid } from '@diagram-craft/utils/id';

type WikiRenameTransition = {
  source: { pathname: string; nodeId: string };
  destinationPathname?: string;
};

const relativeDate = (iso: string): string => {
  const ms = Date.now() - new Date(iso).getTime();
  const days = Math.floor(ms / 86400000);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  const weeks = Math.floor(days / 7);
  if (weeks === 1) return '1 week ago';
  if (weeks < 5) return `${weeks} weeks ago`;
  const months = Math.floor(days / 30);
  if (months === 1) return '1 month ago';
  return `${months} months ago`;
};

export const MarkdownEditorScreen = () => {
  const params = useParams({ strict: false });
  const search = useSearch({ strict: false });
  const pathname = useLocation({ select: location => location.pathname });
  const router = useRouter();
  const [renameTransition, setRenameTransition] = useState<WikiRenameTransition>();
  // The tree can drop the old path before the router has switched to the new one.
  const renamingNodeId =
    renameTransition &&
    (pathname === renameTransition.source.pathname ||
      pathname === renameTransition.destinationPathname)
      ? renameTransition.source.nodeId
      : undefined;
  // workspaceSlug is always present: this screen only mounts under the entity/project/content
  // wiki routes. nodeId is omitted by the new-document routes, which signals draft mode.
  const workspaceSlug = params.workspaceSlug!;
  const {
    nodeId: resolvedNodeId,
    isDraft,
    resolving
  } = useWikiNodeId({
    redirect: !renamingNodeId
  });
  const nodeId = renamingNodeId ?? resolvedNodeId;
  const { projectId, entityId } = params;
  const navigate = useNavigate();
  const href = useLocation({ select: location => location.href });
  const { openDiagram, dialog: openDiagramDialog } = useOpenDiagram();
  const [pendingDiagram, setPendingDiagram] = useState<{ href: string; open: () => void } | null>(
    null
  );
  const requestedMode = search.mode;
  const requestedPanel = search.panel;
  const historyMode = search.historyMode === 'compare' ? 'compare' : 'preview';
  const compareMode = search.compareMode ?? 'to-current';
  const draftName = search.draftName ?? 'Untitled document';
  const draftFolder = search.draftFolder;
  const draftType = search.draftType ?? null;
  const draftTemplate = search.draftTemplate ?? null;
  const selectedRevisionId = search.revisionId;
  const contentScope: ContentScope = projectId
    ? { kind: 'project', workspaceId: workspaceSlug, projectId }
    : entityId
      ? { kind: 'entity', workspaceId: workspaceSlug, entityId }
      : { kind: 'workspace', workspaceId: workspaceSlug };

  const { data, isLoading, isError } = useMarkdownContent(workspaceSlug, nodeId);
  const { data: documentTypes = [], isLoading: documentTypesLoading } =
    useDocumentTypes(workspaceSlug);
  const { data: workspaceTemplates = [], isLoading: workspaceTemplatesLoading } =
    useDocumentTemplates(workspaceSlug, null);
  const { data: projectTemplates = [], isLoading: projectTemplatesLoading } = useDocumentTemplates(
    workspaceSlug,
    projectId ?? null
  );
  const draftTemplates = projectId
    ? [...workspaceTemplates, ...projectTemplates]
    : workspaceTemplates;
  const draftTemplatesLoading = workspaceTemplatesLoading || projectTemplatesLoading;
  const { data: revisions = [], isLoading: revisionsLoading } = useMarkdownRevisions(
    workspaceSlug,
    nodeId
  );
  const { data: governanceWorkflowConfig } = useGovernanceWorkflowConfig(workspaceSlug);
  const { data: workspaceEnums = [] } = useEnums(workspaceSlug);
  const { file, parentLabel, renameFile, deleteFile } = useMarkdownDocumentScope({
    workspaceSlug,
    nodeId,
    projectId,
    entityId
  });
  const { data: wikiComments = [] } = useWikiComments(workspaceSlug, nodeId, !isDraft);
  const rootWikiComments = useMemo(() => wikiComments.filter(c => !c.parentPostId), [wikiComments]);
  const hasWikiComments = rootWikiComments.length > 0;
  const openWikiCommentsCount = useMemo(
    () => rootWikiComments.filter(c => c.resolvedAt == null).length,
    [rootWikiComments]
  );
  const isReadOnly = !!file?.read_only;
  const updatedLabel = file?.updated_at ? relativeDate(file.updated_at) : null;

  useEffect(() => {
    if (
      renameTransition &&
      (!renamingNodeId ||
        (pathname === renameTransition.destinationPathname && resolvedNodeId === renamingNodeId))
    ) {
      setRenameTransition(current => (current === renameTransition ? undefined : current));
    }
  }, [pathname, renameTransition, renamingNodeId, resolvedNodeId]);

  const handleRenameFile = useCallback(
    async (newName: string) => {
      const source = { pathname, nodeId };
      setRenameTransition({ source });
      const clearTransition = () =>
        setRenameTransition(current => (current?.source === source ? undefined : current));

      try {
        const renamed = await renameFile(newName);
        if (!renamed || router.latestLocation.pathname !== source.pathname) {
          clearTransition();
          return;
        }

        const ref = markdownPageRef(renamed);
        const route = projectId
          ? projectMarkdownRoute(workspaceSlug, asProjectPublicId(projectId), ref)
          : entityId
            ? entityMarkdownRoute(workspaceSlug, asEntityPublicId(entityId), ref)
            : workspaceMarkdownRoute(workspaceSlug, ref);
        const destinationPathname = router.buildLocation(route).pathname;
        setRenameTransition(current =>
          current?.source === source ? { source, destinationPathname } : current
        );
        await navigate({ ...route, search: true, hash: true, replace: true });
      } catch (error) {
        clearTransition();
        throw error;
      }
    },
    [entityId, navigate, nodeId, pathname, projectId, renameFile, router, workspaceSlug]
  );

  const updateSearch = useCallback<MarkdownEditorSearchUpdate>(
    (next, replace = false) => {
      // This screen is shared across three sibling wiki routes with identical search schemas;
      // there is no single static route to scope navigate to, so the updater needs this cast.
      navigate({
        search: ((previous: MarkdownSearchParams) => ({
          ...previous,
          ...next
        })) as never,
        replace
      });
    },
    [navigate]
  );

  const diagram = useMarkdownDiagramSessionTracking({
    workspaceSlug,
    projectId,
    entityId,
    initialSessionId: search.diagramSessionId ?? newid(),
    onSessionIdChange: sessionId => updateSearch({ diagramSessionId: sessionId }, true)
  });

  const handleNavigateBack = useCallback(() => {
    if (projectId) {
      navigate(projectDetailRoute(workspaceSlug, asProjectPublicId(projectId)));
    } else if (entityId) {
      navigate(entityDetailRoute(workspaceSlug, asEntityPublicId(entityId)));
    } else {
      navigate({ to: '/$workspaceSlug/content', params: { workspaceSlug } });
    }
  }, [entityId, navigate, projectId, workspaceSlug]);

  const folderPath = file ? parentPath(file.path) : null;
  const handleShowFolderContents = useCallback(() => {
    if (folderPath === null) return;
    if (projectId) {
      navigate(projectContentFolderRoute(workspaceSlug, asProjectPublicId(projectId), folderPath));
    } else if (entityId) {
      navigate(entityContentFolderRoute(workspaceSlug, asEntityPublicId(entityId), folderPath));
    } else {
      navigate(workspaceContentFolderRoute(workspaceSlug, folderPath));
    }
  }, [entityId, folderPath, navigate, projectId, workspaceSlug]);

  const exitMarkdownEditor = useCallback(() => {
    updateSearch({
      mode: 'preview',
      panel: 'preview',
      revisionId: undefined,
      historyMode: undefined,
      compareMode: undefined,
      diagramSessionId: undefined
    });
  }, [updateSearch]);

  const navigateToSavedDraft = useCallback(
    (savedFile: ProjectFile) => {
      if (projectId) {
        navigate(
          projectMarkdownRoute(workspaceSlug, asProjectPublicId(projectId), savedFile.id, {
            mode: 'edit'
          })
        );
      } else if (entityId) {
        navigate(
          entityMarkdownRoute(workspaceSlug, asEntityPublicId(entityId), savedFile.id, {
            mode: 'edit'
          })
        );
      } else {
        navigate(workspaceMarkdownRoute(workspaceSlug, savedFile.id, { mode: 'edit' }));
      }
    },
    [entityId, navigate, projectId, workspaceSlug]
  );

  const navigateToConversation = useCallback(
    (conversationId: string) => {
      navigate({
        to: '/$workspaceSlug/assistant',
        params: { workspaceSlug },
        search: { conversation: conversationId }
      });
    },
    [navigate, workspaceSlug]
  );

  const downloadAttachment = useCallback(
    (attachment: ProjectFile) => {
      const path = encodeURIComponent(attachment.path);
      const href = projectId
        ? applicationWorkspacePath(
            workspaceSlug,
            `/projects/${projectId}/files/download?path=${path}`
          )
        : entityId
          ? applicationWorkspacePath(
              workspaceSlug,
              `/entities/${entityId}/content/files/download?path=${path}`
            )
          : applicationWorkspacePath(workspaceSlug, `/content/files/download?path=${path}`);
      downloadUrl(href, attachment.original_filename ?? attachment.name);
    },
    [entityId, projectId, workspaceSlug]
  );

  const openAttachment = useCallback(
    (attachment: ProjectFile) => {
      if (attachment.type === 'markdown') {
        if (projectId) {
          navigate(
            projectMarkdownRoute(
              workspaceSlug,
              asProjectPublicId(projectId),
              markdownPageRef(attachment)
            )
          );
        } else if (entityId) {
          navigate(
            entityMarkdownRoute(
              workspaceSlug,
              asEntityPublicId(entityId),
              markdownPageRef(attachment)
            )
          );
        } else {
          navigate(workspaceMarkdownRoute(workspaceSlug, markdownPageRef(attachment)));
        }
        return;
      }

      void openDiagram(attachment.id, () => {
        if (projectId) {
          navigate(projectDiagramRoute(workspaceSlug, asProjectPublicId(projectId), attachment.id));
        } else if (entityId) {
          navigate(entityDiagramRoute(workspaceSlug, asEntityPublicId(entityId), attachment.id));
        } else {
          navigate({
            to: '/$workspaceSlug/content/diagrams/$diagramId',
            params: { workspaceSlug, diagramId: attachment.id }
          });
        }
      });
    },
    [entityId, navigate, openDiagram, projectId, workspaceSlug]
  );

  const controller = useMarkdownEditorController({
    context: {
      workspaceSlug,
      nodeId,
      isDraft,
      isReadOnly,
      data,
      file,
      documentTitle: isDraft ? draftName : (file?.name ?? 'Markdown document'),
      contentScope
    },
    draft: {
      name: draftName,
      folder: draftFolder,
      type: draftType,
      template: draftTemplate,
      templates: draftTemplates,
      templatesLoading: draftTemplatesLoading
    },
    config: {
      documentTypes,
      documentTypesLoading,
      governanceWorkflowConfig,
      workspaceEnums
    },
    navigation: {
      requestedMode,
      requestedPanel,
      diagramSessionId: search.diagramSessionId,
      historyMode,
      compareMode,
      selectedRevisionId,
      revisions,
      revisionsLoading,
      updatedLabel,
      updateSearch,
      onNavigateBack: handleNavigateBack,
      onNavigateToSavedDraft: navigateToSavedDraft,
      onExit: exitMarkdownEditor,
      onNavigateToConversation: navigateToConversation
    },
    attachments: {
      onOpenAttachment: openAttachment,
      onDownloadAttachment: downloadAttachment
    },
    file: {
      renameFile: handleRenameFile,
      deleteFile
    },
    diagram
  });

  const warnOnDiagramOpen =
    !isReadOnly && controller.screen.screenState.screenMode === 'edit' && controller.document.dirty;
  const requestOpenDiagram = useCallback(
    (open: () => void) => {
      if (warnOnDiagramOpen) {
        setPendingDiagram({ href, open });
      } else {
        open();
      }
    },
    [href, warnOnDiagramOpen]
  );
  const cancelDiagramOpen = useCallback(() => setPendingDiagram(null), []);

  useEffect(() => {
    setPendingDiagram(current => (current?.href === href ? current : null));
  }, [href]);

  if (!isDraft && ((!renamingNodeId && resolving) || isLoading)) {
    return (
      <div className={styles.screen}>
        <LoadingState text="Loading…" />
      </div>
    );
  }

  if (!isDraft && isError && !data) {
    return (
      <div className={styles.screen}>
        <div className={styles.loading}>Failed to load document.</div>
      </div>
    );
  }

  return (
    <MdxContext.Provider
      value={{ workspaceSlug, projectId, entityId, nodeId: isDraft ? undefined : nodeId }}
    >
      {openDiagramDialog}
      <Dialog
        open={pendingDiagram?.href === href}
        onClose={cancelDiagramOpen}
        title="Discard unsaved wiki changes?"
        width={420}
        buttons={[
          { label: 'Cancel', type: 'cancel', onClick: cancelDiagramOpen },
          {
            label: 'Discard and open diagram',
            type: 'danger',
            onClick: () => {
              cancelDiagramOpen();
              if (pendingDiagram?.href === href) pendingDiagram.open();
            }
          }
        ]}
      >
        Opening this diagram will discard unsaved changes to this page’s text and properties.
      </Dialog>
      <MarkdownDiagramSessionContext.Provider
        value={{
          sessionId: diagram.sessionId,
          trackCreatedDiagram: diagram.trackCreatedDiagram,
          requestOpenDiagram
        }}
      >
        <MarkdownEditorContent
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          entityId={entityId}
          nodeId={nodeId}
          commentId={search.commentId}
          parentLabel={parentLabel}
          isDraft={isDraft}
          isReadOnly={isReadOnly}
          controller={controller}
          hasWikiComments={hasWikiComments}
          openWikiCommentsCount={openWikiCommentsCount}
          onNavigateBack={handleNavigateBack}
          onShowFolderContents={folderPath === null ? undefined : handleShowFolderContents}
          revisions={revisions}
          revisionsLoading={revisionsLoading}
          selectedRevisionId={selectedRevisionId}
          historyMode={historyMode}
          compareMode={compareMode}
          updatedLabel={updatedLabel}
          presentSlide={isDraft ? undefined : search.present}
          onPresentChange={(slide, replace) => updateSearch({ present: slide }, replace)}
          dialogs={<MarkdownEditorDialogs fileName={file?.name ?? ''} controller={controller} />}
        />
      </MarkdownDiagramSessionContext.Provider>
    </MdxContext.Provider>
  );
};
