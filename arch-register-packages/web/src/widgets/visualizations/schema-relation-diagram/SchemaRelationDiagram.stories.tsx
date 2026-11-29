import type { Meta, StoryObj } from '@storybook/react-vite';
import { SchemaRelationDiagram, dataModelGraphKey } from './SchemaRelationDiagram';
import {
  createStoryQueryClient,
  StoryProviders,
  WORKSPACE,
  frameControls
} from '../../shared/mdx/StorybookHarness';

const graph = {
  templateId: 'default',
  nodes: [
    { id: 'component', name: 'Component', kind: 'schema' as const },
    { id: 'system', name: 'System', kind: 'schema' as const },
    { id: 'domain', name: 'Domain', kind: 'schema' as const }
  ],
  edges: [
    {
      id: 'c1',
      from: 'component',
      to: 'system',
      kind: 'containment' as const,
      label: 'belongs to',
      cardinality: '1'
    },
    {
      id: 'c2',
      from: 'system',
      to: 'domain',
      kind: 'containment' as const,
      label: 'belongs to',
      cardinality: '1'
    },
    { id: 'r1', from: 'system', to: 'component', kind: 'relation' as const, label: 'Uses' }
  ]
};

const client = createStoryQueryClient();
client.setQueryData(dataModelGraphKey(WORKSPACE, 'default'), graph);

const meta = {
  title: 'Widgets/Visualizations/Schema relations',
  tags: ['mdx', 'block'],
  ...frameControls,
  parameters: { layout: 'padded' }
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Overview: Story = {
  render: () => (
    <StoryProviders client={client}>
      <SchemaRelationDiagram config={{ template: 'default' }} />
    </StoryProviders>
  )
};
