// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildMarkdownCloseImpactSummary,
  clearMarkdownDiagramSession,
  getMarkdownDiagramSession,
  hashDiagramContent,
  rememberCreatedMarkdownDiagram,
  rememberMarkdownDiagramOriginal,
  updateMarkdownDiagramSessionRecord
} from './markdownDiagramSession';

describe('markdownDiagramSession', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('stores the original snapshot only once per session and diagram', () => {
    rememberMarkdownDiagramOriginal('session-1', {
      diagramId: 'diagram-1',
      path: 'a/diagram.json',
      name: 'Diagram 1',
      originalContent: '{"a":1}'
    });
    rememberMarkdownDiagramOriginal('session-1', {
      diagramId: 'diagram-1',
      path: 'a/diagram.json',
      name: 'Diagram 1 updated',
      originalContent: '{"a":2}'
    });

    expect(getMarkdownDiagramSession('session-1').rollbackRecords).toEqual([
      {
        diagramId: 'diagram-1',
        path: 'a/diagram.json',
        name: 'Diagram 1',
        originalContent: '{"a":1}',
        originalContentHash: hashDiagramContent('{"a":1}'),
        sawCollaborators: false
      }
    ]);
  });

  it('updates saved hashes without overwriting the original snapshot', () => {
    rememberMarkdownDiagramOriginal('session-1', {
      diagramId: 'diagram-1',
      path: 'a/diagram.json',
      name: 'Diagram 1',
      originalContent: '{"a":1}'
    });

    updateMarkdownDiagramSessionRecord('session-1', 'diagram-1', {
      lastSavedContentHash: 'saved-hash',
      name: 'Renamed'
    });

    expect(getMarkdownDiagramSession('session-1').rollbackRecords[0]).toEqual({
      diagramId: 'diagram-1',
      path: 'a/diagram.json',
      name: 'Renamed',
      originalContent: '{"a":1}',
      originalContentHash: hashDiagramContent('{"a":1}'),
      lastSavedContentHash: 'saved-hash',
      sawCollaborators: false
    });
  });

  it('keeps collaborator state once detected', () => {
    rememberMarkdownDiagramOriginal('session-1', {
      diagramId: 'diagram-1',
      path: 'a/diagram.json',
      name: 'Diagram 1',
      originalContent: '{"a":1}'
    });

    updateMarkdownDiagramSessionRecord('session-1', 'diagram-1', { sawCollaborators: true });
    updateMarkdownDiagramSessionRecord('session-1', 'diagram-1', { sawCollaborators: false });

    expect(getMarkdownDiagramSession('session-1').rollbackRecords[0]?.sawCollaborators).toBe(true);
  });

  it('reads legacy rollback records and preserves both lists on subsequent writes', () => {
    const original = {
      diagramId: 'diagram-1',
      path: 'a/diagram.json',
      name: 'Diagram 1',
      originalContent: '{}',
      originalContentHash: hashDiagramContent('{}'),
      sawCollaborators: false
    };
    window.sessionStorage.setItem(
      'markdown-diagram-session-v1',
      JSON.stringify({ 'session-1': [original] })
    );
    expect(getMarkdownDiagramSession('session-1')).toEqual({
      createdDiagrams: [],
      rollbackRecords: [original]
    });

    const created = { id: 'new', path: 'a/new.json', name: 'New diagram' };
    rememberCreatedMarkdownDiagram('session-1', created);
    rememberMarkdownDiagramOriginal('session-1', {
      diagramId: created.id,
      path: created.path,
      name: created.name,
      originalContent: '{}'
    });
    updateMarkdownDiagramSessionRecord('session-1', original.diagramId, {
      lastSavedContentHash: 'saved-hash'
    });

    expect(getMarkdownDiagramSession('session-1')).toEqual({
      createdDiagrams: [created],
      rollbackRecords: [
        { ...original, lastSavedContentHash: 'saved-hash' },
        { ...original, diagramId: created.id, path: created.path, name: created.name }
      ]
    });
  });

  it('clears only the requested session', () => {
    rememberMarkdownDiagramOriginal('session-1', {
      diagramId: 'diagram-1',
      path: 'a/diagram.json',
      name: 'Diagram 1',
      originalContent: '{"a":1}'
    });
    rememberMarkdownDiagramOriginal('session-2', {
      diagramId: 'diagram-2',
      path: 'b/diagram.json',
      name: 'Diagram 2',
      originalContent: '{"a":2}'
    });
    const created = { id: 'new-2', path: 'b/new.json' };
    rememberCreatedMarkdownDiagram('session-1', { id: 'new-1', path: 'a/new.json' });
    rememberCreatedMarkdownDiagram('session-2', created);

    clearMarkdownDiagramSession('session-1');

    expect(getMarkdownDiagramSession('session-1')).toEqual({
      createdDiagrams: [],
      rollbackRecords: []
    });
    expect(getMarkdownDiagramSession('session-2').createdDiagrams).toEqual([created]);
    expect(getMarkdownDiagramSession('session-2').rollbackRecords).toHaveLength(1);
  });

  it('builds the close impact summary', () => {
    const summary = buildMarkdownCloseImpactSummary({
      createdDiagrams: [
        { id: 'created-delete', path: 'attachments/created-delete.json', name: 'Created delete' },
        { id: 'created-keep', path: 'attachments/created-keep.json', name: 'Created keep' }
      ],
      savedBody: 'Saved body mentions created-keep',
      records: [
        {
          diagramId: 'revertable',
          path: 'attachments/revertable.json',
          name: 'Revertable',
          originalContent: '{}',
          originalContentHash: 'orig',
          lastSavedContentHash: 'same',
          lastSavedRevision: 'expected-revision',
          sawCollaborators: false
        },
        {
          diagramId: 'collaborative',
          path: 'attachments/collaborative.json',
          name: 'Collaborative',
          originalContent: '{}',
          originalContentHash: 'orig',
          lastSavedContentHash: 'same',
          sawCollaborators: true
        },
        {
          diagramId: 'changed',
          path: 'attachments/changed.json',
          name: 'Changed',
          originalContent: '{}',
          originalContentHash: 'orig',
          lastSavedContentHash: 'old',
          lastSavedRevision: 'older-revision',
          sawCollaborators: false
        },
        {
          diagramId: 'legacy',
          path: 'attachments/legacy.json',
          name: 'Legacy',
          originalContent: '{}',
          originalContentHash: 'orig',
          lastSavedContentHash: 'same',
          sawCollaborators: false
        },
        {
          diagramId: 'created-delete',
          path: 'attachments/created-delete.json',
          name: 'Created delete',
          originalContent: '{}',
          originalContentHash: 'orig',
          lastSavedContentHash: 'same',
          sawCollaborators: false
        }
      ],
      currentContentHashes: {
        revertable: 'same',
        collaborative: 'same',
        changed: 'new',
        legacy: 'same',
        'created-delete': 'same'
      }
    });

    expect(summary).toEqual({
      createdDiagramsToDelete: [
        { id: 'created-delete', path: 'attachments/created-delete.json', name: 'Created delete' }
      ],
      revertableDiagrams: [
        {
          diagramId: 'revertable',
          path: 'attachments/revertable.json',
          name: 'Revertable',
          expectedRevision: 'expected-revision'
        }
      ],
      nonRevertableDiagrams: [
        {
          diagramId: 'collaborative',
          path: 'attachments/collaborative.json',
          name: 'Collaborative',
          reason: 'collaborative'
        },
        {
          diagramId: 'changed',
          path: 'attachments/changed.json',
          name: 'Changed',
          reason: 'changed'
        },
        {
          diagramId: 'legacy',
          path: 'attachments/legacy.json',
          name: 'Legacy',
          reason: 'unverified'
        }
      ]
    });
  });
});
