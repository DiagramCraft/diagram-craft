import { TbChartDots3 } from 'react-icons/tb';
import { defineWidget } from '../../shared/defineWidget';
import { configBlockMdx } from '../../shared/mdx/configBlock';
import { MermaidDiagram } from './MermaidDiagram';
import { mermaidDiagramCodec } from './MermaidDiagramCodec';
import { MermaidDiagramConfigForm } from './MermaidDiagramConfigForm';
import { mermaidDiagramConfigSchema } from './types';

export default defineWidget({
  type: 'MermaidDiagram',
  category: 'visualizations',
  name: 'Mermaid diagram',
  description: 'Render a diagram from Mermaid source, such as a flowchart or sequence diagram.',
  keywords: ['mermaid', 'diagram', 'flowchart', 'sequence', 'er', 'chart'],
  configSchema: mermaidDiagramConfigSchema,
  configDialog: { size: 'large' },
  component: MermaidDiagram,
  configForm: MermaidDiagramConfigForm,
  icon: TbChartDots3,
  mdx: configBlockMdx({
    codec: mermaidDiagramCodec.codec,
    placeholder: 'Add a Mermaid diagram…',
    fullWidth: true
  })
});
