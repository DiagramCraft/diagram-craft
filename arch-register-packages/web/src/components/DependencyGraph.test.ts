import { describe, expect, it } from 'vitest';
import {
  getFanoutOffset,
  groupEdgesForFanout,
  type DependencyGraphEdge
} from './DependencyGraph';

// Effective offset along the canonical (A -> B) perpendicular. An edge running B -> A uses the
// opposite perpendicular, so its own-direction offset is negated.
const canonicalOffset = (
  groups: ReturnType<typeof groupEdgesForFanout>,
  edge: DependencyGraphEdge
) => getFanoutOffset(groups, edge) * (edge.from <= edge.to ? 1 : -1);

describe('getFanoutOffset', () => {
  it('gives opposite-direction edges distinct sides', () => {
    const ab: DependencyGraphEdge = { id: '1', from: 'A', to: 'B' };
    const ba: DependencyGraphEdge = { id: '2', from: 'B', to: 'A' };
    const groups = groupEdgesForFanout([ab, ba]);

    expect(canonicalOffset(groups, ab)).toBeLessThan(0);
    expect(canonicalOffset(groups, ba)).toBeGreaterThan(0);
  });

  it('is independent of edge order', () => {
    const ab: DependencyGraphEdge = { id: '1', from: 'A', to: 'B' };
    const ba: DependencyGraphEdge = { id: '2', from: 'B', to: 'A' };
    const groups = groupEdgesForFanout([ba, ab]);

    expect(canonicalOffset(groups, ba)).not.toBe(canonicalOffset(groups, ab));
  });

  it('returns zero for a single edge', () => {
    const ab: DependencyGraphEdge = { id: '1', from: 'A', to: 'B' };
    expect(getFanoutOffset(groupEdgesForFanout([ab]), ab)).toBe(0);
  });
});
