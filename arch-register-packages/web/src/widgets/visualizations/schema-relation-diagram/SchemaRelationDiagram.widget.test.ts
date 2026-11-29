import { describe, expect, it } from 'vitest';
import { isValidComponentConfig } from '../../shared/widgetRegistry';
import widget from './SchemaRelationDiagram.widget';
import { toDependencyGraph } from './schemaRelationGraphData';

describe('SchemaRelationDiagram widget', () => {
  it('requires a template', () => {
    expect(isValidComponentConfig(widget, { template: '' })).toBe(false);
    expect(isValidComponentConfig(widget, { template: 'default' })).toBe(true);
    expect(isValidComponentConfig(widget, { template: 'default', schema: 'component' })).toBe(true);
  });
});

describe('toDependencyGraph', () => {
  it('maps relations to the typed edge style and labels cardinality', () => {
    const graph = toDependencyGraph(
      {
        nodes: [
          { id: 'a', name: 'A', kind: 'schema' },
          { id: 'b', name: 'B', kind: 'schema' }
        ],
        edges: [
          {
            id: '1',
            from: 'a',
            to: 'b',
            kind: 'containment',
            label: 'belongs to',
            cardinality: '1'
          },
          { id: '2', from: 'a', to: 'b', kind: 'relation', label: 'Uses' }
        ]
      },
      'a'
    );
    expect(graph.edges.map(e => e.kind)).toEqual(['containment', 'typed']);
    expect(graph.edges[0]!.label).toBe('belongs to (1)');
    expect(graph.nodes[0]!.data.focused).toBe(true);
  });
});
