import { describe, expect, it } from 'vitest';
import { mermaidDiagramCodec } from './MermaidDiagramCodec';

const SAFE_PROP_VALUE = /^[a-zA-Z0-9_\-.,()%\s]*$/;

describe('mermaidDiagramCodec', () => {
  it('round-trips source with special characters', () => {
    const config = { source: 'sequenceDiagram\n  A->>B: "hi" [x]; <y> åäö' };
    const encoded = mermaidDiagramCodec.encode(config);
    expect(mermaidDiagramCodec.decode(encoded)).toEqual(config);
  });

  it('encodes to a value that passes the MDX prop filter', () => {
    const encoded = mermaidDiagramCodec.encode({ source: 'graph TD\n  A-->B: "x"' });
    expect(JSON.stringify(encoded)).toBeDefined();
    expect(SAFE_PROP_VALUE.test(JSON.stringify(encoded).replace(/["{}:]/g, ''))).toBe(true);
  });

  it('returns null for undefined input', () => {
    expect(mermaidDiagramCodec.decode(undefined)).toBeNull();
  });
});
