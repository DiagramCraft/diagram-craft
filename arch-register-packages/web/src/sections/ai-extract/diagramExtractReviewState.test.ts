import { describe, expect, it } from 'vitest';
import {
  duplicateNames,
  edgesToCreate,
  orientEdge,
  resolveEndpointIds,
  toDiagramRows,
  updateNodeRow
} from './diagramExtractReviewState';

const result = {
  nodes: [
    {
      tempId: 'a',
      label: 'API',
      schemaId: 's1',
      group: null,
      technology: null,
      confidence: 0.9,
      evidence: '',
      match: null
    },
    {
      tempId: 'b',
      label: 'DB',
      schemaId: null,
      group: null,
      technology: null,
      confidence: 0.5,
      evidence: '',
      match: { entityId: 'e9', name: 'DB', score: 1 }
    },
    {
      tempId: 'c',
      label: 'Cache',
      schemaId: 's1',
      group: null,
      technology: null,
      confidence: 0.8,
      evidence: '',
      match: null
    }
  ],
  edges: [
    {
      sourceTempId: 'a',
      targetTempId: 'b',
      label: null,
      direction: 'forward' as const,
      relationSchemaId: 'r1',
      confidence: 0.9,
      evidence: ''
    },
    {
      sourceTempId: 'a',
      targetTempId: 'c',
      label: null,
      direction: 'backward' as const,
      relationSchemaId: null,
      confidence: 0.9,
      evidence: ''
    }
  ],
  unmappedTypes: []
};

describe('diagram extract review state', () => {
  it('only commits edges whose endpoints resolve and that have a relation schema', () => {
    const { nodes, edges } = toDiagramRows(result);
    // b has no schema but is a create-candidate only if linked; unlinked => unresolved
    expect(edgesToCreate(nodes, edges)).toHaveLength(0);
    const linked = updateNodeRow(nodes, 'b', r => ({ ...r, mode: 'link' }));
    expect(edgesToCreate(linked, edges).map(e => e.id)).toEqual(['edge-0']);
  });

  it('drops edges to rejected nodes', () => {
    const { nodes, edges } = toDiagramRows(result);
    const linked = updateNodeRow(nodes, 'b', r => ({ ...r, mode: 'link' }));
    const rejected = updateNodeRow(linked, 'a', r => ({ ...r, accepted: false }));
    expect(edgesToCreate(rejected, edges)).toHaveLength(0);
  });

  it('swaps endpoints for backward arrows', () => {
    expect(orientEdge({ sourceTempId: 'a', targetTempId: 'b', direction: 'backward' })).toEqual({
      outTempId: 'b',
      inTempId: 'a'
    });
  });

  it('resolves linked and created ids', () => {
    const { nodes } = toDiagramRows(result);
    const linked = updateNodeRow(nodes, 'b', r => ({ ...r, mode: 'link' }));
    const ids = resolveEndpointIds(linked, [{ id: 'new1', name: 'API' }]);
    expect(ids.get('a')).toBe('new1');
    expect(ids.get('b')).toBe('e9');
  });

  it('detects duplicate names among new entities', () => {
    const { nodes } = toDiagramRows(result);
    const dup = updateNodeRow(nodes, 'c', r => ({ ...r, name: 'api' }));
    expect([...duplicateNames(dup)]).toEqual(['api']);
  });
});
