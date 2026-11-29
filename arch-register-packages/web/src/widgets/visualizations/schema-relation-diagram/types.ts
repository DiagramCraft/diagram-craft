import { z } from 'zod';
import { withInitial } from '../../shared/configSchema';

export const schemaRelationDiagramConfigSchema = z.object({
  template: withInitial(z.string().min(1), ''),
  /** Symbolic schema id; when set, only that schema and its direct neighbours are shown. */
  schema: z.string().optional()
});

export type SchemaRelationDiagramConfig = z.infer<typeof schemaRelationDiagramConfigSchema>;
