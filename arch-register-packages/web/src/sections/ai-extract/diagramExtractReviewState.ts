export type DiagramExtractPhase = 'input' | 'scanning' | 'review' | 'done';

export type DiagramExtractionResult = {
  nodes: Array<{
    tempId: string;
    label: string;
    schemaId: string | null;
    group: string | null;
    technology: string | null;
    confidence: number;
    evidence: string;
    match: { entityId: string; name: string; score: number } | null;
  }>;
  edges: Array<{
    sourceTempId: string;
    targetTempId: string;
    label: string | null;
    direction: 'forward' | 'backward' | 'both' | 'none';
    relationSchemaId: string | null;
    confidence: number;
    evidence: string;
  }>;
  unmappedTypes: string[];
};

export type DiagramNodeRow = {
  tempId: string;
  name: string;
  schemaId: string;
  confidence: number;
  evidence: string;
  group: string | null;
  technology: string | null;
  match: { entityId: string; name: string; score: number } | null;
  /** 'link' reuses the suggested existing entity, 'create' makes a new one. */
  mode: 'create' | 'link';
  accepted: boolean;
};

export type DiagramEdgeRow = {
  id: string;
  sourceTempId: string;
  targetTempId: string;
  label: string | null;
  direction: 'forward' | 'backward' | 'both' | 'none';
  relationSchemaId: string;
  confidence: number;
  evidence: string;
  accepted: boolean;
};

export const LOW_CONFIDENCE = 0.7;

export const toDiagramRows = (
  result: DiagramExtractionResult
): { nodes: DiagramNodeRow[]; edges: DiagramEdgeRow[] } => ({
  nodes: result.nodes.map(n => ({
    tempId: n.tempId,
    name: n.label,
    schemaId: n.schemaId ?? '',
    confidence: n.confidence,
    evidence: n.evidence,
    group: n.group,
    technology: n.technology,
    match: n.match,
    mode: 'create',
    accepted: true
  })),
  edges: result.edges.map((e, i) => ({
    id: `edge-${i}`,
    sourceTempId: e.sourceTempId,
    targetTempId: e.targetTempId,
    label: e.label,
    direction: e.direction,
    relationSchemaId: e.relationSchemaId ?? '',
    confidence: e.confidence,
    evidence: e.evidence,
    accepted: true
  }))
});

export const updateNodeRow = (
  rows: DiagramNodeRow[],
  tempId: string,
  update: (row: DiagramNodeRow) => DiagramNodeRow
) => rows.map(r => (r.tempId === tempId ? update(r) : r));

export const updateEdgeRow = (
  rows: DiagramEdgeRow[],
  id: string,
  update: (row: DiagramEdgeRow) => DiagramEdgeRow
) => rows.map(r => (r.id === id ? update(r) : r));

/** Node rows that will be created as new entities. */
export const nodesToCreate = (nodes: DiagramNodeRow[]) =>
  nodes.filter(n => n.accepted && !(n.mode === 'link' && n.match) && n.schemaId && n.name.trim());

/** Id an accepted node resolves to: the linked existing entity, or null (resolved after create). */
const linkedEntityId = (n: DiagramNodeRow) =>
  n.mode === 'link' && n.match ? n.match.entityId : null;

/**
 * Edges that can be committed: accepted, a relation schema chosen, and both endpoints accepted
 * (and, if they are new entities, creatable).
 */
export const edgesToCreate = (nodes: DiagramNodeRow[], edges: DiagramEdgeRow[]) => {
  const creatable = new Set(nodesToCreate(nodes).map(n => n.tempId));
  const linked = new Set(
    nodes.filter(n => n.accepted && linkedEntityId(n) !== null).map(n => n.tempId)
  );
  const ok = (id: string) => creatable.has(id) || linked.has(id);
  return edges.filter(
    e => e.accepted && e.relationSchemaId && ok(e.sourceTempId) && ok(e.targetTempId)
  );
};

/**
 * An arrow runs from source to target; the relation's "out" endpoint is the source and its
 * "in" endpoint the target. A backward arrow swaps them. 'both'/'none' are treated as forward.
 */
export const orientEdge = (
  e: Pick<DiagramEdgeRow, 'sourceTempId' | 'targetTempId' | 'direction'>
) =>
  e.direction === 'backward'
    ? { outTempId: e.targetTempId, inTempId: e.sourceTempId }
    : { outTempId: e.sourceTempId, inTempId: e.targetTempId };

/** Resolves tempIds to entity ids given the created entities (matched by name). */
export const resolveEndpointIds = (
  nodes: DiagramNodeRow[],
  created: Array<{ id: string; name: string }>
) => {
  const byName = new Map(created.map(c => [c.name, c.id]));
  const ids = new Map<string, string>();
  for (const n of nodes) {
    if (!n.accepted) continue;
    const linked = linkedEntityId(n);
    const id = linked ?? byName.get(n.name);
    if (id) ids.set(n.tempId, id);
  }
  return ids;
};

export const duplicateNames = (nodes: DiagramNodeRow[]) => {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const n of nodesToCreate(nodes)) {
    const k = n.name.trim().toLowerCase();
    if (seen.has(k)) dup.add(k);
    seen.add(k);
  }
  return dup;
};
