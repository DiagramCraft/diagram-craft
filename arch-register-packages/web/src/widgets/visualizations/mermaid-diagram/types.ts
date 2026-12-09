import { z } from 'zod';
import { withInitial } from '../../shared/configSchema';

export const mermaidDiagramConfigSchema = z.object({
  source: withInitial(z.string().min(1), 'graph TD\n  A[Start] --> B[End]')
});

export type MermaidDiagramConfig = z.infer<typeof mermaidDiagramConfigSchema>;
