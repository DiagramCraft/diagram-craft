import { createBlobConfigCodec } from '../../shared/configSchema';
import { mermaidDiagramConfigSchema } from './types';

// Mermaid source contains characters the flat MDX attribute filter rejects, so the whole config
// is stored as a single encoded attribute.
export const mermaidDiagramCodec = createBlobConfigCodec(mermaidDiagramConfigSchema);
