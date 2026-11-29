import { TbHierarchy2 } from 'react-icons/tb';
import { defineWidget } from '../../shared/defineWidget';
import { flatConfigCodec } from '../../shared/configSchema';
import { configBlockMdx } from '../../shared/mdx/configBlock';
import { SchemaRelationDiagram } from './SchemaRelationDiagram';
import { schemaRelationDiagramConfigSchema } from './types';

export default defineWidget({
  type: 'SchemaRelationDiagram',
  category: 'visualizations',
  name: 'Schema relations',
  description:
    'A diagram of how the schemas of a data model relate. Used by the generated data model documentation.',
  configSchema: schemaRelationDiagramConfigSchema,
  keywords: ['schema', 'data model', 'relations', 'er', 'diagram'],
  component: SchemaRelationDiagram,
  icon: TbHierarchy2,
  mdx: configBlockMdx({
    codec: flatConfigCodec(schemaRelationDiagramConfigSchema),
    placeholder: 'Schema relations',
    fullWidth: true
  })
});
