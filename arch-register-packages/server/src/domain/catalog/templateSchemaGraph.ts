import {
  SCHEMA_TEMPLATES,
  type SchemaTemplate,
  type SymbolicReference,
  type TemplateSchema
} from './schemaTemplates';

export type TemplateSchemaGraphNode = {
  id: string;
  name: string;
  /** `schema` nodes are part of the template; `external` nodes are cross-template or dependency targets. */
  kind: 'schema' | 'external' | 'any';
  /** Symbolic id of the schema; set for `schema` nodes (and cross-template references). */
  symId?: string;
  color?: string;
  icon?: string;
  category?: string;
};

export type TemplateSchemaGraphEdge = {
  id: string;
  from: string;
  to: string;
  kind: 'containment' | 'reference' | 'relation';
  label: string;
  /** Human readable cardinality of the `to` end, e.g. "exactly one". Not set for typed relations. */
  cardinality?: string;
};

export type TemplateSchemaGraph = {
  templateId: string;
  nodes: TemplateSchemaGraphNode[];
  edges: TemplateSchemaGraphEdge[];
};

const ANY_NODE_ID = '*';

const nodeIdOf = (reference: SymbolicReference): string => {
  if (typeof reference === 'string') return reference;
  if ('dependencyId' in reference) return `dep:${reference.dependencyId}`;
  return `ext:${reference.templateId}/${reference.symId}`;
};

const cardinalityLabel = (min: number, max: number): string => {
  if (max === 1) return min >= 1 ? '1' : '0..1';
  if (max < 0) return min >= 1 ? '1..*' : '0..*';
  return min === max ? `${min}` : `${min}..${max}`;
};

const externalNode = (
  reference: SymbolicReference,
  template: SchemaTemplate
): TemplateSchemaGraphNode | undefined => {
  if (typeof reference === 'string') return undefined;
  if ('dependencyId' in reference) {
    const name =
      template.dependencies?.find(d => d.id === reference.dependencyId)?.name ??
      reference.dependencyId;
    return { id: nodeIdOf(reference), name, kind: 'external' };
  }
  const schema = SCHEMA_TEMPLATES.find(t => t.id === reference.templateId)?.schemas.find(
    s => s.symId === reference.symId
  );
  return {
    id: nodeIdOf(reference),
    name: schema?.name ?? reference.symId,
    kind: 'external',
    symId: reference.symId,
    color: schema?.color
  };
};

const schemaNode = (schema: TemplateSchema): TemplateSchemaGraphNode => ({
  id: schema.symId,
  name: schema.name,
  kind: 'schema',
  symId: schema.symId,
  color: schema.color,
  icon: schema.icon,
  category: schema.category
});

/**
 * Builds a graph of how the schemas of a template relate: containment and reference fields as
 * edges between schemas, plus one edge per endpoint pair of every typed relation schema.
 *
 * With `focusSymId`, only the schema and its direct neighbours are returned.
 */
export const buildTemplateSchemaGraph = (
  template: SchemaTemplate,
  options: { focusSymId?: string } = {}
): TemplateSchemaGraph => {
  const nodes = new Map<string, TemplateSchemaGraphNode>();
  const edges: TemplateSchemaGraphEdge[] = [];

  for (const schema of template.schemas) nodes.set(schema.symId, schemaNode(schema));

  const ensureNode = (reference: SymbolicReference): string => {
    const id = nodeIdOf(reference);
    if (!nodes.has(id)) {
      const node = externalNode(reference, template);
      if (node) nodes.set(id, node);
    }
    return id;
  };

  for (const schema of template.schemas) {
    for (const field of schema.fields) {
      if (field.type !== 'reference' && field.type !== 'containment') continue;
      edges.push({
        id: `${field.type}:${schema.symId}:${field.id}`,
        from: schema.symId,
        to: ensureNode(field.symSchemaId),
        kind: field.type,
        label: field.predicate ?? (field.type === 'containment' ? 'belongs to' : 'references'),
        cardinality: cardinalityLabel(field.minCount, field.maxCount)
      });
    }
  }

  for (const relation of template.relationSchemas ?? []) {
    const endpoints = (refs: SymbolicReference[] | 'any'): string[] => {
      if (refs !== 'any') return refs.map(ensureNode);
      nodes.set(ANY_NODE_ID, { id: ANY_NODE_ID, name: 'Any entity', kind: 'any' });
      return [ANY_NODE_ID];
    };
    for (const from of endpoints(relation.inSymSchemaIds)) {
      for (const to of endpoints(relation.outSymSchemaIds)) {
        edges.push({
          id: `relation:${relation.symId}:${from}:${to}`,
          from,
          to,
          kind: 'relation',
          label: relation.name
        });
      }
    }
  }

  const { focusSymId } = options;
  if (focusSymId === undefined) {
    return { templateId: template.id, nodes: [...nodes.values()], edges };
  }

  // A relation endpoint that is unrestricted ("any") applies to the focused schema too, so the
  // wildcard end is replaced by the focused schema, unless it is already the other end.
  const focusEdges = new Map<string, TemplateSchemaGraphEdge>();
  for (const edge of edges) {
    let { from, to } = edge;
    if (edge.kind === 'relation' && (from === ANY_NODE_ID || to === ANY_NODE_ID)) {
      if (from !== focusSymId && to !== focusSymId) {
        if (from === ANY_NODE_ID) from = focusSymId;
        if (to === ANY_NODE_ID) to = focusSymId;
      }
    } else if (from !== focusSymId && to !== focusSymId) {
      continue;
    }
    const id =
      from === edge.from && to === edge.to
        ? edge.id
        : `relation:${edge.id.split(':')[1]}:${from}:${to}`;
    if (!focusEdges.has(id)) focusEdges.set(id, { ...edge, id, from, to });
  }
  const keep = new Set<string>([focusSymId]);
  for (const edge of focusEdges.values()) {
    keep.add(edge.from);
    keep.add(edge.to);
  }
  return {
    templateId: template.id,
    nodes: [...nodes.values()].filter(n => keep.has(n.id)),
    edges: [...focusEdges.values()]
  };
};
