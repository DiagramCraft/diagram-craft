import { useCallback, useRef, useState, type ChangeEvent } from 'react';
import type { ProjectFile } from '@arch-register/api-types/projectContentContract';
import type { MarkdownContent } from '@arch-register/api-types/projectMarkdownContract';
import {
  useDeleteMarkdownAttachment,
  useUploadMarkdownAttachment
} from '../../hooks/useAttachments';
import type { ContentScope } from '../../hooks/useContentScope';
import { orpcClient } from '../../lib/orpcClient';

export type MarkdownEditorAttachmentsOptions = {
  contentScope: ContentScope;
  nodeId: string;
  isReadOnly: boolean;
  data: MarkdownContent | undefined;
  onOpenAttachment: (attachment: ProjectFile) => void;
  onDownloadAttachment: (attachment: ProjectFile) => void;
};

export const useMarkdownEditorAttachments = ({
  contentScope,
  nodeId,
  isReadOnly,
  data,
  onOpenAttachment,
  onDownloadAttachment
}: MarkdownEditorAttachmentsOptions) => {
  const uploadAttachmentMutation = useUploadMarkdownAttachment(contentScope, nodeId);
  const { mutateAsync: deleteAttachment, isPending: isDeleting } = useDeleteMarkdownAttachment(
    contentScope,
    nodeId
  );
  const [attachmentDeleteTarget, setAttachmentDeleteTarget] = useState<ProjectFile | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const workspace = contentScope.workspaceId;
  const deleteCreatedDiagramAttachments = useCallback(
    async (diagramIds: string[]) => {
      if (diagramIds.length === 0) return [];

      // Resolve IDs against the saved document in case an attachment was moved or removed.
      const { attachments, body } = await orpcClient.projects.getMarkdownContent({
        params: { workspace, nodeId }
      });
      const ids = new Set(diagramIds);
      const deletedIds: string[] = [];
      for (const { id, path, type } of attachments) {
        if (type !== 'diagram' || !ids.has(id) || body.includes(id)) continue;
        await deleteAttachment(path);
        deletedIds.push(id);
      }
      return deletedIds;
    },
    [deleteAttachment, nodeId, workspace]
  );

  const onOpen = useCallback(
    (attachment: ProjectFile) => {
      if (attachment.type === 'file') {
        onDownloadAttachment(attachment);
        return;
      }
      onOpenAttachment(attachment);
    },
    [onDownloadAttachment, onOpenAttachment]
  );

  const onInputChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = '';
      for (const file of files) {
        await uploadAttachmentMutation.mutateAsync(file);
      }
    },
    [uploadAttachmentMutation]
  );

  const onRequestDelete = useCallback((attachment: ProjectFile) => {
    setAttachmentDeleteTarget(attachment);
  }, []);

  const onDeleteConfirm = useCallback(async () => {
    if (!attachmentDeleteTarget || isReadOnly) return;
    await deleteAttachment(attachmentDeleteTarget.path);
    setAttachmentDeleteTarget(null);
  }, [attachmentDeleteTarget, deleteAttachment, isReadOnly]);

  const cancelDelete = useCallback(() => setAttachmentDeleteTarget(null), []);

  return {
    items: data?.attachments ?? [],
    fileInputRef,
    isUploading: uploadAttachmentMutation.isPending,
    isDeleting,
    onOpen,
    onInputChange,
    onRequestDelete,
    attachmentDeleteTarget,
    onDeleteConfirm,
    cancelDelete,
    deleteCreatedDiagramAttachments
  };
};
