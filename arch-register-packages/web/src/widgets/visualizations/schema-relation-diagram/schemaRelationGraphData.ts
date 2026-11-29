import type { DependencyGraphEdge, DependencyGraphNode } from '../../../components/DependencyGraph';

export type SchemaGraphResponse = {
  nodes: Array<{
    id: string;
    name: string;
    kind: 'schema' | 'external' | 'any';
    color?: string;
    category?: string;
  }>;
  edges: Array<{
    id: string;
    from: string;
    to: string;
    kind: 'containment' | 'reference' | 'relation';
    label: string;
    cardinality?: string;
  }>;
};

export type SchemaNodeData = {
  name: string;
  kind: 'schema' | 'external' | 'any';
  color?: string;
  focused: boolean;
};

/** Maps the API graph onto DependencyGraph's node/edge model. Relations reuse the 'typed' edge style. */
export const toDependencyGraph = (
  graph: SchemaGraphResponse,
  focusId?: string
): { nodes: DependencyGraphNode<SchemaNodeData>[]; edges: DependencyGraphEdge[] } => ({
  nodes: graph.nodes.map(node => ({
    id: node.id,
    data: {
      name: node.name,
      kind: node.kind,
      color: node.color,
      focused: node.id === focusId
    }
  })),
  edges: graph.edges.map(edge => ({
    id: edge.id,
    from: edge.from,
    to: edge.to,
    kind: edge.kind === 'relation' ? 'typed' : edge.kind,
    label: edge.cardinality ? `${edge.label} (${edge.cardinality})` : edge.label
  }))
});
