// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DialogContextProvider } from '@diagram-craft/app-components/Dialog';
import { DIAGRAM_REVISION_CONFLICT } from '@arch-register/api-types/projectContentContract';
import { ApiError } from '../../lib/http';
import { MarkdownCloseDialog } from './MarkdownCloseDialog';
import {
  clearMarkdownDiagramSession,
  getMarkdownDiagramSession,
  hashDiagramContent,
  rememberCreatedMarkdownDiagram,
  rememberMarkdownDiagramOriginal,
  updateMarkdownDiagramSessionRecord,
  type DiagramSessionRecord
} from './markdownDiagramSession';
import { useMarkdownCloseFlow } from './useMarkdownCloseFlow';

const sessionId = 'markdown-session';
const diagram = (id: string, name = id): DiagramSessionRecord => ({
  id,
  name,
  path: `attachments/${id}.json`
});
const originalContent = { title: 'Original' };
const editedContent = { title: 'Edited' };
const editedRevision = 'edited-revision';

const rememberDiagram = ({ id, path, name }: DiagramSessionRecord) => {
  rememberMarkdownDiagramOriginal(sessionId, {
    diagramId: id,
    path,
    name: name ?? id,
    originalContent: JSON.stringify(originalContent)
  });
};

const trackEditedDiagram = (record: DiagramSessionRecord) => {
  rememberDiagram(record);
  updateMarkdownDiagramSessionRecord(sessionId, record.id, {
    lastSavedContentHash: hashDiagramContent(JSON.stringify(editedContent)),
    lastSavedRevision: editedRevision
  });
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.sessionStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  clearMarkdownDiagramSession(sessionId);
  vi.unstubAllGlobals();
});

const mountEditor = async (created: DiagramSessionRecord[], savedBody = '') => {
  created.forEach(record => rememberCreatedMarkdownDiagram(sessionId, record));
  const deleteAttachment = vi.fn<(path: string) => Promise<void>>().mockResolvedValue(undefined);
  const loadUnreferencedDiagramAttachmentPaths = vi.fn(
    async () =>
      new Map(
        created.filter(record => !savedBody.includes(record.id)).map(({ id, path }) => [id, path])
      )
  );
  const revertDiagram = vi
    .fn<(id: string, content: Record<string, unknown>, expectedRevision: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  const refreshDiagramPreviewCaches = vi
    .fn<(ids: string[]) => Promise<void>>()
    .mockResolvedValue(undefined);
  const onFinalize = vi.fn(() => clearMarkdownDiagramSession(sessionId));

  const Editor = () => {
    const { createdDiagrams, records } = getMarkdownDiagramSession(sessionId);
    const flow = useMarkdownCloseFlow({
      dirty: false,
      hasPendingDiagramChanges:
        createdDiagrams.length > 0 || records.some(record => !!record.lastSavedContentHash),
      savedBody,
      sessionId,
      loadDiagramContentByPath: async () => editedContent,
      revertDiagram,
      refreshDiagramPreviewCaches,
      deleteAttachment,
      loadUnreferencedDiagramAttachmentPaths,
      documentId: 'document',
      transitionKey: 'document|edit',
      onFinalize
    });

    return (
      <>
        <button type="button" onClick={() => void flow.handleClose()}>
          Exit editor
        </button>
        <MarkdownCloseDialog
          open={flow.closeDialogOpen}
          summary={flow.closeSummary}
          error={flow.closeError}
          isClosing={flow.isClosing}
          onCancel={flow.handleCancelClose}
          onCloseWithSelection={ids => void flow.handleConfirmClose(ids)}
        />
      </>
    );
  };

  act(() =>
    root.render(
      <DialogContextProvider onDialogShow={() => undefined} onDialogHide={() => undefined}>
        <Editor />
      </DialogContextProvider>
    )
  );
  await click('Exit editor');
  return {
    deleteAttachment,
    loadUnreferencedDiagramAttachmentPaths,
    revertDiagram,
    refreshDiagramPreviewCaches,
    onFinalize
  };
};

const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find(
    element => element.textContent === label
  );
  expect(found, label).toBeDefined();
  return found!;
};

const click = (label: string) => act(async () => button(label).click());
const dialog = () => document.querySelector('[role="alertdialog"]');
const errorMessage = () => dialog()?.querySelector('[role="alert"]')?.textContent;
const checkbox = (name: string) => {
  const row = [...document.querySelectorAll('label')].find(label =>
    label.textContent?.includes(name)
  );
  return row?.querySelector<HTMLInputElement>('input[type="checkbox"]');
};

const rejectSnapshotWrites = () =>
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage quota reached', 'QuotaExceededError');
  });

test('keeps saved diagram edits on discard when storing the snapshot exceeds the quota', async () => {
  const setItem = rejectSnapshotWrites();
  const edited = diagram('edited', 'Edited diagram');
  trackEditedDiagram(edited);

  const editor = await mountEditor([]);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(dialog()?.textContent).toContain(
    'The original diagram couldn’t be stored. Your saved changes will be kept.'
  );
  expect(checkbox('Edited diagram')?.disabled).toBe(true);
  expect(checkbox('Edited diagram')?.checked).toBe(false);

  await click('Close');

  expect(editor.revertDiagram).not.toHaveBeenCalled();
  expect(editor.refreshDiagramPreviewCaches).toHaveBeenCalledWith([edited.id]);
  expect(editor.onFinalize).toHaveBeenCalledOnce();
  expect(dialog()).toBeNull();
  expect(getMarkdownDiagramSession(sessionId).records).toEqual([]);
  expect(setItem).toHaveBeenCalledOnce();
});

test('closes without prompting when an unsnapshotted diagram was opened without edits', async () => {
  const setItem = rejectSnapshotWrites();
  rememberDiagram(diagram('viewed'));

  const editor = await mountEditor([]);

  expect(dialog()).toBeNull();
  expect(editor.onFinalize).toHaveBeenCalledOnce();
  expect(setItem).toHaveBeenCalledOnce();
});

test('resumes after one attachment is deleted and the next deletion fails', async () => {
  const first = diagram('first', 'First attachment');
  const second = diagram('second', 'Second attachment');
  const absent = diagram('absent', 'Already removed attachment');
  const referenced = diagram('referenced', 'Referenced attachment');
  const editor = await mountEditor(
    [absent, first, second, referenced],
    '<DiagramEmbed id="referenced" />'
  );
  const movedPath = 'attachments/moved.json';
  editor.loadUnreferencedDiagramAttachmentPaths.mockResolvedValue(
    new Map([
      [first.id, movedPath],
      [second.id, second.path]
    ])
  );
  const pending = Promise.withResolvers<void>();
  editor.deleteAttachment.mockResolvedValueOnce(undefined).mockReturnValueOnce(pending.promise);

  await click('Close');
  expect(button('Close').disabled).toBe(true);
  expect(button('Cancel').disabled).toBe(true);
  act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
  });
  expect(dialog()).not.toBeNull();
  await act(async () => pending.reject(new ApiError(503, 'Attachment storage is unavailable')));

  expect(errorMessage()).toBe('Attachment storage is unavailable');
  expect(dialog()?.textContent).not.toContain('Already removed attachment');
  expect(dialog()?.textContent).not.toContain('First attachment');
  expect(dialog()?.textContent).toContain('Second attachment');
  expect(getMarkdownDiagramSession(sessionId).createdDiagrams).toEqual([second, referenced]);
  expect(editor.onFinalize).not.toHaveBeenCalled();

  await click('Close');
  expect(editor.deleteAttachment.mock.calls).toEqual([[movedPath], [second.path], [second.path]]);
  expect(editor.onFinalize).toHaveBeenCalledOnce();
  expect(errorMessage()).toBeUndefined();
});

test('retries only the unfinished rollback and preserves which diagrams to keep', async () => {
  const attachment = diagram('new', 'New attachment');
  const first = diagram('first', 'First diagram');
  const second = diagram('second', 'Second diagram');
  const keep = diagram('keep', 'Keep this diagram');
  [attachment, first, second, keep].forEach(trackEditedDiagram);
  const editor = await mountEditor([attachment]);
  editor.revertDiagram
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new ApiError(409, 'Could not restore the second diagram'));

  act(() => checkbox('Keep this diagram')?.click());
  expect(checkbox('Keep this diagram')?.checked).toBe(false);
  await click('Close');

  expect(errorMessage()).toBe('Could not restore the second diagram');
  expect(checkbox('First diagram')).toBeUndefined();
  expect(checkbox('Second diagram')?.checked).toBe(true);
  expect(checkbox('Keep this diagram')?.checked).toBe(false);
  expect(editor.onFinalize).not.toHaveBeenCalled();

  await click('Close');

  expect(editor.deleteAttachment.mock.calls).toEqual([[attachment.path]]);
  expect(editor.revertDiagram.mock.calls).toEqual([
    [first.id, originalContent, editedRevision],
    [second.id, originalContent, editedRevision],
    [second.id, originalContent, editedRevision]
  ]);
  expect(editor.refreshDiagramPreviewCaches).toHaveBeenCalledWith(
    expect.arrayContaining([attachment.id, first.id, second.id, keep.id])
  );
  expect(editor.refreshDiagramPreviewCaches).toHaveBeenCalledBefore(editor.onFinalize);
  expect(editor.onFinalize).toHaveBeenCalledOnce();
});

test('retains the pending preview refresh after canceling and reopening the dialog', async () => {
  const attachment = diagram('new', 'New attachment');
  const edited = diagram('edited', 'Edited diagram');
  trackEditedDiagram(edited);
  const editor = await mountEditor([attachment]);
  editor.refreshDiagramPreviewCaches.mockRejectedValueOnce(new Error('Preview refresh failed'));

  await click('Close');
  expect(errorMessage()).toBe('Preview refresh failed');
  await click('Cancel');
  await click('Exit editor');

  expect(dialog()).not.toBeNull();
  expect(errorMessage()).toBeUndefined();
  expect(dialog()?.textContent).not.toContain('New attachment');
  expect(checkbox('Edited diagram')).toBeUndefined();
  await click('Close');

  expect(editor.deleteAttachment.mock.calls).toEqual([[attachment.path]]);
  expect(editor.revertDiagram.mock.calls).toEqual([[edited.id, originalContent, editedRevision]]);
  expect(editor.refreshDiagramPreviewCaches.mock.calls).toEqual([
    [[edited.id, attachment.id]],
    [[edited.id, attachment.id]]
  ]);
  expect(editor.onFinalize).toHaveBeenCalledOnce();
});

test('keeps a diagram saved again after opening the dialog and lets the user finish closing', async () => {
  const changed = diagram('changed', 'Changed diagram');
  const remaining = diagram('remaining', 'Remaining diagram');
  const keep = diagram('keep', 'Keep this diagram');
  [changed, remaining, keep].forEach(trackEditedDiagram);
  const editor = await mountEditor([]);
  expect(checkbox('Changed diagram')?.checked).toBe(true);
  act(() => checkbox('Keep this diagram')?.click());

  const newerContent = { title: 'Another editor’s changes' };
  const newerRevision = 'newer-revision';
  const saved = new Map([
    [changed.id, { content: newerContent, revision: newerRevision }],
    [remaining.id, { content: editedContent, revision: editedRevision }],
    [keep.id, { content: editedContent, revision: editedRevision }]
  ]);
  editor.revertDiagram.mockImplementation(async (id, content, expectedRevision) => {
    if (expectedRevision !== saved.get(id)?.revision) {
      throw new ApiError(409, 'The saved diagram revision has changed.', {
        data: { reason: DIAGRAM_REVISION_CONFLICT, expected: true }
      });
    }
    saved.set(id, { content: content as typeof originalContent, revision: 'restored-revision' });
  });

  await click('Close');

  expect(errorMessage()).toContain('“Changed diagram” changed after you opened this dialog');
  expect(checkbox('Changed diagram')?.checked).toBe(false);
  expect(checkbox('Changed diagram')?.disabled).toBe(true);
  expect(checkbox('Remaining diagram')?.checked).toBe(true);
  expect(checkbox('Keep this diagram')?.checked).toBe(false);
  expect(editor.onFinalize).not.toHaveBeenCalled();

  await click('Close');

  expect(editor.revertDiagram.mock.calls).toEqual([
    [changed.id, originalContent, editedRevision],
    [remaining.id, originalContent, editedRevision]
  ]);
  expect(saved.get(changed.id)).toEqual({ content: newerContent, revision: newerRevision });
  expect(saved.get(remaining.id)?.content).toEqual(originalContent);
  expect(saved.get(keep.id)?.content).toEqual(editedContent);
  expect(editor.onFinalize).toHaveBeenCalledOnce();
});
