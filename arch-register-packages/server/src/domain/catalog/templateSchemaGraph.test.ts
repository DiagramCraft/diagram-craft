import { describe, expect, it } from 'vitest';
import { SCHEMA_TEMPLATES } from './schemaTemplates';
import { buildTemplateSchemaGraph } from './templateSchemaGraph';

const template = SCHEMA_TEMPLATES.find(t => t.id === 'default')!;

describe('buildTemplateSchemaGraph', () => {
  it('has a node per schema and only edges between known nodes', () => {
    const graph = buildTemplateSchemaGraph(template);
    const ids = new Set(graph.nodes.map(n => n.id));
    for (const schema of template.schemas) expect(ids.has(schema.symId)).toBe(true);
    for (const edge of graph.edges) {
      expect(ids.has(edge.from)).toBe(true);
      expect(ids.has(edge.to)).toBe(true);
    }
  });

  it('includes containment, reference and relation edges', () => {
    const kinds = new Set(buildTemplateSchemaGraph(template).edges.map(e => e.kind));
    expect(kinds.has('containment')).toBe(true);
    expect(kinds.has('relation')).toBe(true);
  });

  it('limits a focused graph to the schema and its direct neighbours', () => {
    const graph = buildTemplateSchemaGraph(template, { focusSymId: 'component' });
    expect(graph.nodes.some(n => n.id === 'component')).toBe(true);
    expect(graph.nodes.length).toBeLessThan(template.schemas.length);
    for (const edge of graph.edges) {
      expect([edge.from, edge.to]).toContain('component');
    }
  });

  it('builds a valid graph for every template', () => {
    for (const t of SCHEMA_TEMPLATES) {
      const graph = buildTemplateSchemaGraph(t);
      const ids = new Set(graph.nodes.map(n => n.id));
      for (const edge of graph.edges) {
        expect(ids.has(edge.from) && ids.has(edge.to)).toBe(true);
      }
    }
  });

  it('includes unrestricted relations in a focused graph of any schema', () => {
    const rc = SCHEMA_TEMPLATES.find(t => t.id === 'risk-compliance')!;
    const graph = buildTemplateSchemaGraph(rc, { focusSymId: 'control' });
    const edge = graph.edges.find(e => e.id === 'relation:risk-affects:risk:control');
    expect(edge).toBeDefined();
    expect(graph.nodes.some(n => n.id === 'risk')).toBe(true);
    expect(graph.nodes.some(n => n.id === '*')).toBe(false);
  });

  it('keeps the wildcard node when focusing the constrained end', () => {
    const rc = SCHEMA_TEMPLATES.find(t => t.id === 'risk-compliance')!;
    const graph = buildTemplateSchemaGraph(rc, { focusSymId: 'risk' });
    expect(graph.edges.some(e => e.id === 'relation:risk-affects:risk:*')).toBe(true);
    expect(graph.nodes.some(n => n.id === '*')).toBe(true);
  });
});
