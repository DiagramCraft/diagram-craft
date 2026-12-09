import type { Meta, StoryObj } from '@storybook/react-vite';
import { MermaidDiagram } from './MermaidDiagram';
import { configDialogStory, StoryProviders } from '../../shared/mdx/StorybookHarness';

const meta = {
  title: 'Widgets/Visualizations/Mermaid diagram',
  tags: ['mdx', 'block'],
  parameters: {
    layout: 'padded',
    docs: {
      description: {
        component:
          'Wiki pages: Renders Mermaid source (flowcharts, sequence and ER diagrams and more) as an inline diagram that follows the light or dark theme. Invalid source shows the Mermaid error instead of the diagram.'
      }
    }
  }
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Flowchart: Story = {
  render: () => (
    <StoryProviders>
      <MermaidDiagram
        config={{ source: 'graph TD\n  A[Client] --> B{Gateway}\n  B --> C[Service]' }}
      />
    </StoryProviders>
  )
};

export const InvalidSource: Story = {
  render: () => (
    <StoryProviders>
      <MermaidDiagram config={{ source: 'graph TD\n  A -->' }} />
    </StoryProviders>
  )
};

export const ConfigDialog = configDialogStory('MermaidDiagram');
