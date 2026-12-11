import { useMemo, useState, useEffect, useRef } from 'react';
import { SimpleGraph } from '@diagram-craft/graph/graph';
import { getConnectedComponents } from '@diagram-craft/graph/connectivity';
import { layoutLayered } from '@diagram-craft/graph/layout/layeredLayout';
import { layoutForceDirected } from '@diagram-craft/graph/layout/forceDirectedLayout';
import { layoutTree } from '@diagram-craft/graph/layout/treeLayout';
import type { Point } from '@diagram-craft/geometry/point';
import styles from './DependencyGraph.module.css';

export type LayoutAlgorithm = 'layered' | 'force' | 'tree' | 'hierarchy';

export type DependencyGraphNode<T> = {
  id: string;
  data: T;
};

export type DependencyGraphEdge = {
  id: string;
  from: string;
  to: string;
  label?: string;
  kind?: string;
  color?: string;
  relationId?: string;
};

export type LayoutOptions = {
  // Common options
  horizontalSpacing?: number;
  verticalSpacing?: number;

  // Force-directed specific
  iterations?: number;
  springStrength?: number;
  repulsionStrength?: number;
  idealEdgeLength?: number;

  // Layered specific
  crossingMinimizationIterations?: number;
};

type Props<T> = {
  nodes: DependencyGraphNode<T>[];
  edges: DependencyGraphEdge[];
  layout: LayoutAlgorithm;
  layoutOptions?: LayoutOptions;
  nodeWidth?: number;
  nodeHeight?: number;
  renderNode: (node: DependencyGraphNode<T>) => React.ReactNode;
  nodeKind?: (node: DependencyGraphNode<T>) => string | undefined;
  onNodeClick?: (id: string) => void;
  onNodeContextMenu?: (id: string, event: React.MouseEvent) => void;
  onEdgeClick?: (edge: DependencyGraphEdge, event: React.MouseEvent) => void;
  highlightedIds?: ReadonlySet<string>;
};

const PADDING = 48;
const FANOUT_SPACING = 16;

const pairKey = (from: string, to: string): string => [from, to].sort().join('::');

// Groups edges rendered in the same visual bucket (straight vs. hierarchy-arc) by their
// unordered endpoint pair, so multiple edges between the same two nodes can fan out instead
// of overlapping exactly.
const groupEdgesByPair = (edgeList: DependencyGraphEdge[]): Map<string, DependencyGraphEdge[]> => {
  const map = new Map<string, DependencyGraphEdge[]>();
  for (const edge of edgeList) {
    const key = pairKey(edge.from, edge.to);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(edge);
  }
  return map;
};

// The returned offset is applied along the perpendicular of the edge's own direction, which
// flips for edges running opposite to the pair's canonical (sorted) orientation. The sign is
// flipped here to compensate, so every edge in a pair fans out on a distinct side regardless
// of its direction.
export const getFanoutOffset = (
  groups: Map<string, DependencyGraphEdge[]>,
  edge: DependencyGraphEdge
): number => {
  const group = groups.get(pairKey(edge.from, edge.to));
  if (!group || group.length <= 1) return 0;
  const index = group.indexOf(edge);
  const canonicalSign = edge.from <= edge.to ? 1 : -1;
  return (index - (group.length - 1) / 2) * FANOUT_SPACING * canonicalSign;
};

export const groupEdgesForFanout = groupEdgesByPair;

/**
 * Distance from rectangle center to its border along direction (ux, uy).
 * hw/hh are half-width and half-height.
 */
const rectBorderDist = (ux: number, uy: number, hw: number, hh: number): number =>
  Math.min(
    Math.abs(ux) > 1e-6 ? hw / Math.abs(ux) : Infinity,
    Math.abs(uy) > 1e-6 ? hh / Math.abs(uy) : Infinity
  );

const normalize = (dx: number, dy: number): [number, number] => {
  const len = Math.sqrt(dx * dx + dy * dy);
  return len > 1e-6 ? [dx / len, dy / len] : [0, 0];
};

const renderSelfLoop = (
  edge: DependencyGraphEdge,
  pos: Point,
  nodeWidth: number,
  nodeHeight: number,
  edgeClass: string,
  highlighted: boolean,
  includeKind: boolean
): React.JSX.Element => {
  const loopSize = Math.max(nodeWidth, nodeHeight) * 0.8;
  const startX = pos.x + nodeWidth / 2;
  const startY = pos.y;
  const endX = pos.x;
  const endY = pos.y + nodeHeight / 2;
  const c1x = startX + loopSize;
  const c2y = endY + loopSize;
  const labelX = pos.x + loopSize * 0.7;
  const labelY = pos.y + loopSize * 0.7;
  return (
    <g key={edge.id}>
      <path
        d={`M ${startX} ${startY} C ${c1x} ${startY}, ${endX} ${c2y}, ${endX} ${endY}`}
        className={edgeClass}
        {...(includeKind ? { 'data-kind': edge.kind } : {})}
        data-highlighted={highlighted}
        fill="none"
        markerEnd="url(#dep-arrow)"
      />
      {edge.label && (
        <text
          x={labelX}
          y={labelY}
          className={styles.eEdgeLabel}
          data-highlighted={highlighted}
          textAnchor="middle"
          dominantBaseline="middle"
        >
          {edge.label}
        </text>
      )}
    </g>
  );
};

export const DependencyGraph = <T,>({
  nodes,
  edges,
  layout,
  layoutOptions = {},
  nodeWidth = 160,
  nodeHeight = 48,
  renderNode,
  nodeKind,
  onNodeClick,
  onNodeContextMenu,
  onEdgeClick,
  highlightedIds
}: Props<T>) => {
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const svgRef = useRef<SVGSVGElement>(null);
  // Kept in a ref so the wheel handler always reads the current zoom without
  // needing to re-register the listener on every zoom change.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const connectedEdges = useMemo(() => {
    if (!hoveredNodeId) return new Set<string>();
    return new Set(
      edges.filter(e => e.from === hoveredNodeId || e.to === hoveredNodeId).map(e => e.id)
    );
  }, [hoveredNodeId, edges]);

  // Parallel-edge fan-out: straight edges and hierarchy arcs are mutually exclusive rendering
  // buckets per edge (gated by kind === 'containment' + layout), so each bucket is grouped
  // independently by unordered endpoint pair.
  const straightPairGroups = useMemo(() => {
    const straightEdges = edges.filter(
      e => e.from !== e.to && !(layout === 'hierarchy' && e.kind !== 'containment')
    );
    return groupEdgesByPair(straightEdges);
  }, [edges, layout]);

  const arcPairGroups = useMemo(() => {
    if (layout !== 'hierarchy') return new Map<string, DependencyGraphEdge[]>();
    return groupEdgesByPair(edges.filter(e => e.from !== e.to && e.kind !== 'containment'));
  }, [edges, layout]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey) {
        // Pinch zoom (browser translates pinch to wheel + ctrlKey)
        const delta = e.deltaY;
        const normalized = -(delta % 3 ? delta * 10 : delta / 3);
        const zoomFactor = normalized > 0 ? 1.008 : 1 / 1.008;
        setZoom(prevZoom => Math.max(0.1, Math.min(10, prevZoom * zoomFactor)));
      } else {
        // Two-finger pan
        setPan(prevPan => ({
          x: prevPan.x - e.deltaX * zoomRef.current,
          y: prevPan.y - e.deltaY * zoomRef.current
        }));
      }
    };

    svg.addEventListener('wheel', handleWheel);
    return () => svg.removeEventListener('wheel', handleWheel);
  }, []);

  const positions = useMemo((): Map<string, Point> => {
    if (nodes.length === 0) return new Map();

    const graph = new SimpleGraph<T, { kind?: string }>();
    for (const node of nodes) {
      graph.addVertex({ id: node.id, data: node.data });
    }

    // Hierarchy layout: only containment edges drive node positioning.
    // Reference edges are rendered as arcs and don't affect layout.
    // Self-referencing edges are excluded from layout to avoid cycles.
    const layoutEdges =
      layout === 'hierarchy'
        ? edges.filter(e => e.kind === 'containment' && e.from !== e.to)
        : edges.filter(e => e.from !== e.to);

    for (const edge of layoutEdges) {
      graph.addEdge({
        id: edge.id,
        from: edge.from,
        to: edge.to,
        weight: 1,
        data: { kind: edge.kind }
      });
    }

    const components = getConnectedComponents(graph);
    const hSpacing = layoutOptions.horizontalSpacing ?? nodeWidth + 40;
    const vSpacing = layoutOptions.verticalSpacing ?? nodeHeight + 60;
    const idealLength = layoutOptions.idealEdgeLength ?? Math.max(nodeWidth, nodeHeight);

    const result = new Map<string, Point>();
    let xOffset = 0;

    for (const component of components) {
      if (component.vertices.length === 0) continue;

      const startId = component.vertices[0]!.id;
      let componentPositions: Map<string, Point>;

      switch (layout) {
        case 'layered':
        case 'hierarchy':
          componentPositions = layoutLayered(graph, [startId], {
            horizontalSpacing: hSpacing,
            verticalSpacing: vSpacing,
            direction: 'down',
            crossingMinimizationIterations: layoutOptions.crossingMinimizationIterations ?? 10
          });
          break;
        case 'force':
          componentPositions = layoutForceDirected(graph, [startId], {
            idealEdgeLength: idealLength,
            iterations: layoutOptions.iterations ?? 300,
            springStrength: layoutOptions.springStrength ?? 0.5,
            repulsionStrength: layoutOptions.repulsionStrength ?? 1.0
          });
          break;
        case 'tree':
          componentPositions = layoutTree(graph, startId, {
            horizontalSpacing: hSpacing,
            verticalSpacing: vSpacing,
            direction: 'down'
          });
          break;
      }

      if (componentPositions.size === 0) continue;

      const xs = Array.from(componentPositions.values()).map(p => p.x);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const compWidth = maxX - minX + nodeWidth;

      for (const [id, pos] of componentPositions) {
        result.set(id, { x: pos.x - minX + xOffset, y: pos.y });
      }

      xOffset += compWidth + hSpacing;
    }

    // For hierarchy layout the edge convention is child → parent, so the layered
    // layout assigns children to layer 0 (top). Flip Y so parents appear at the top.
    if (layout === 'hierarchy' && result.size > 0) {
      const maxY = Math.max(...Array.from(result.values()).map(p => p.y));
      for (const [id, pos] of result) {
        result.set(id, { x: pos.x, y: maxY - pos.y });
      }
    }

    return result;
  }, [nodes, edges, layout, layoutOptions, nodeWidth, nodeHeight]);

  const viewBox = useMemo(() => {
    if (positions.size === 0) return '0 0 400 300';

    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of positions.values()) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    // Fanned-out parallel edges bow sideways from their midpoint by up to this much beyond the
    // node bounds; pad the viewBox on every side by the largest fan-out group's extent so curves
    // don't get clipped.
    const pairCounts = new Map<string, number>();
    for (const edge of edges) {
      if (edge.from === edge.to) continue;
      const key = pairKey(edge.from, edge.to);
      pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
    }
    const maxGroupSize = Math.max(1, ...Array.from(pairCounts.values()));
    const fanoutPadding = ((maxGroupSize - 1) / 2) * FANOUT_SPACING;

    const vbMinX = minX - nodeWidth / 2 - PADDING - fanoutPadding;
    const vbMinY = minY - nodeHeight / 2 - PADDING - fanoutPadding;
    const vbMaxX = maxX + nodeWidth / 2 + PADDING + fanoutPadding;
    let vbMaxY = maxY + nodeHeight / 2 + PADDING + fanoutPadding;

    // For hierarchy layout, extend the viewBox downward to include arc peaks for reference edges
    if (layout === 'hierarchy') {
      for (const edge of edges) {
        if (edge.kind === 'containment') continue;
        const fromPos = positions.get(edge.from);
        const toPos = positions.get(edge.to);
        if (!fromPos || !toPos) continue;
        const dist = Math.sqrt((toPos.x - fromPos.x) ** 2 + (toPos.y - fromPos.y) ** 2);
        const arcHeight = Math.max(dist * 0.35, nodeHeight);
        const peakY = (fromPos.y + toPos.y) / 2 + arcHeight;
        vbMaxY = Math.max(vbMaxY, peakY + PADDING);
      }
    }

    return `${vbMinX} ${vbMinY} ${vbMaxX - vbMinX} ${vbMaxY - vbMinY}`;
  }, [positions, nodeWidth, nodeHeight, layout, edges]);

  return (
    <svg
      ref={svgRef}
      className={styles.cDependencyGraph}
      viewBox={viewBox}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        {/*
          fill="context-stroke" makes the arrowhead inherit the stroke color of
          the line/path that references this marker, avoiding CSS-variable
          resolution issues inside <marker> defs.
        */}
        <marker id="dep-arrow" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
          <path d="M0,0 L0,6 L8,3 Z" style={{ fill: 'context-stroke' }} />
        </marker>
      </defs>

      <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
        {/* Straight edges — rendered before nodes so nodes appear on top */}
        {edges.map(edge => {
          const fromPos = positions.get(edge.from);
          const toPos = positions.get(edge.to);
          if (!fromPos || !toPos) return null;

          // In hierarchy layout, reference edges are rendered as arcs in a later pass
          if (layout === 'hierarchy' && edge.kind !== 'containment') return null;

          if (edge.from === edge.to) {
            return renderSelfLoop(
              edge,
              fromPos,
              nodeWidth,
              nodeHeight,
              styles.eEdge!,
              connectedEdges.has(edge.id),
              true
            );
          }

          const dx = toPos.x - fromPos.x;
          const dy = toPos.y - fromPos.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist === 0) return null;

          const [ux, uy] = normalize(dx, dy);
          const trim = rectBorderDist(ux, uy, nodeWidth / 2, nodeHeight / 2);

          const x1 = fromPos.x + ux * trim;
          const y1 = fromPos.y + uy * trim;
          const x2 = toPos.x - ux * (trim + 2);
          const y2 = toPos.y - uy * (trim + 2);

          const midX = (x1 + x2) / 2;
          const midY = (y1 + y2) / 2;

          const fanout = getFanoutOffset(straightPairGroups, edge);
          let d = `M ${x1} ${y1} L ${x2} ${y2}`;
          let labelX = midX;
          let labelY = midY;
          if (fanout !== 0) {
            const [pux, puy] = [-uy, ux];
            const cx = midX + pux * fanout;
            const cy = midY + puy * fanout;
            d = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
            const t = 0.5;
            labelX = (1 - t) * (1 - t) * x1 + 2 * (1 - t) * t * cx + t * t * x2;
            labelY = (1 - t) * (1 - t) * y1 + 2 * (1 - t) * t * cy + t * t * y2;
          }

          const edgeStyle = edge.color
            ? ({ '--edge-color': edge.color } as React.CSSProperties)
            : undefined;

          return (
            <g key={edge.id}>
              <path
                d={d}
                className={styles.eEdge}
                data-kind={edge.kind}
                data-highlighted={connectedEdges.has(edge.id)}
                markerEnd="url(#dep-arrow)"
                style={edgeStyle}
              />
              {onEdgeClick && (
                <path d={d} className={styles.eEdgeHitArea} onClick={e => onEdgeClick(edge, e)} />
              )}
              {edge.label && (
                <text
                  x={labelX}
                  y={labelY}
                  className={styles.eEdgeLabel}
                  data-highlighted={connectedEdges.has(edge.id)}
                  textAnchor="middle"
                  dominantBaseline="middle"
                >
                  {edge.label}
                </text>
              )}
            </g>
          );
        })}

        {/* Nodes */}
        {nodes.map(node => {
          const pos = positions.get(node.id);
          if (!pos) return null;
          const kind = nodeKind?.(node);

          return (
            <g
              key={node.id}
              data-node
              transform={`translate(${pos.x}, ${pos.y})`}
              onClick={() => onNodeClick?.(node.id)}
              onContextMenu={
                onNodeContextMenu
                  ? e => {
                      e.preventDefault();
                      onNodeContextMenu(node.id, e);
                    }
                  : undefined
              }
              onMouseEnter={() => setHoveredNodeId(node.id)}
              onMouseLeave={() => setHoveredNodeId(null)}
              style={{ cursor: onNodeClick ? 'pointer' : 'default' }}
            >
              <rect
                x={-nodeWidth / 2}
                y={-nodeHeight / 2}
                width={nodeWidth}
                height={nodeHeight}
                rx={6}
                className={styles.eNodeRect}
                data-node-kind={kind}
                data-selected={highlightedIds?.has(node.id) || undefined}
              />
              <foreignObject
                x={-nodeWidth / 2}
                y={-nodeHeight / 2}
                width={nodeWidth}
                height={nodeHeight}
              >
                <div
                  // @ts-expect-error xmlns is required for foreignObject content in some renderers
                  xmlns="http://www.w3.org/1999/xhtml"
                  className={styles.eNodeContent}
                >
                  {renderNode(node)}
                </div>
              </foreignObject>
            </g>
          );
        })}

        {/* Arc edges for reference relations in hierarchy layout — rendered after nodes so arcs appear on top */}
        {layout === 'hierarchy' &&
          edges.map(edge => {
            if (edge.kind === 'containment') return null;
            const fromPos = positions.get(edge.from);
            const toPos = positions.get(edge.to);
            if (!fromPos || !toPos) return null;

            if (edge.from === edge.to) {
              return renderSelfLoop(
                edge,
                fromPos,
                nodeWidth,
                nodeHeight,
                styles.eArcEdge!,
                connectedEdges.has(edge.id),
                true
              );
            }

            const x1 = fromPos.x,
              y1 = fromPos.y;
            const x2 = toPos.x,
              y2 = toPos.y;
            const dist = Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2);
            if (dist === 0) return null;

            // Control point bows downward (positive Y = below the nodes), plus a perpendicular
            // fan-out offset when multiple edges share this endpoint pair.
            const arcHeight = Math.max(dist * 0.35, nodeHeight);
            const fanout = getFanoutOffset(arcPairGroups, edge);
            const [pux, puy] = normalize(-(y2 - y1), x2 - x1);
            const cx = (x1 + x2) / 2 + pux * fanout;
            const cy = (y1 + y2) / 2 + arcHeight + puy * fanout;

            // Source trim: tangent from source toward the control point
            const [ustx, usty] = normalize(cx - x1, cy - y1);
            const srcTrim = rectBorderDist(ustx, usty, nodeWidth / 2, nodeHeight / 2);

            // Target trim: tangent from the control point toward target
            const [uttx, utty] = normalize(x2 - cx, y2 - cy);
            const dstTrim = rectBorderDist(uttx, utty, nodeWidth / 2, nodeHeight / 2) + 2;

            const sx = x1 + ustx * srcTrim;
            const sy = y1 + usty * srcTrim;
            const ex = x2 - uttx * dstTrim;
            const ey = y2 - utty * dstTrim;

            // Position label at t=0.5 on the quadratic bezier curve
            const t = 0.5;
            const labelX = (1 - t) * (1 - t) * sx + 2 * (1 - t) * t * cx + t * t * ex;
            const labelY = (1 - t) * (1 - t) * sy + 2 * (1 - t) * t * cy + t * t * ey;
            const arcD = `M ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`;
            const arcStyle = edge.color
              ? ({ '--edge-color': edge.color } as React.CSSProperties)
              : undefined;

            return (
              <g key={edge.id}>
                <path
                  d={arcD}
                  className={styles.eArcEdge}
                  data-kind={edge.kind}
                  data-highlighted={connectedEdges.has(edge.id)}
                  markerEnd="url(#dep-arrow)"
                  style={arcStyle}
                />
                {onEdgeClick && (
                  <path
                    d={arcD}
                    className={styles.eEdgeHitArea}
                    onClick={e => onEdgeClick(edge, e)}
                  />
                )}
                {edge.label && (
                  <text
                    x={labelX}
                    y={labelY}
                    className={styles.eEdgeLabel}
                    data-highlighted={connectedEdges.has(edge.id)}
                    textAnchor="middle"
                    dominantBaseline="middle"
                  >
                    {edge.label}
                  </text>
                )}
              </g>
            );
          })}
      </g>
    </svg>
  );
};
