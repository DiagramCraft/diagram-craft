import { useQuery } from '@tanstack/react-query';
import { DependencyGraph } from '../../../components/DependencyGraph';
import { EmptyState } from '../../../components/EmptyState';
import { LoadingState } from '../../../components/LoadingState';
import { Banner } from '../../../components/Banner';
import { useWorkspaceContext } from '../../../layouts/WorkspaceContext';
import { orpcClient } from '../../../lib/orpcClient';
import { toDependencyGraph, type SchemaNodeData } from './schemaRelationGraphData';
import type { SchemaRelationDiagramConfig } from './types';

export const dataModelGraphKey = (workspace: string, template: string, schema?: string) =>
  ['data-model-graph', workspace, template, schema ?? null] as const;

const NODE_WIDTH = 150;
const NODE_HEIGHT = 40;

const SchemaNode = ({ data }: { data: SchemaNodeData }) => (
  <div
    title={data.name}
    style={{
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      boxSizing: 'border-box',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '0 8px',
      borderRadius: 6,
      border: `${data.focused ? 2 : 1}px ${data.kind === 'schema' ? 'solid' : 'dashed'} ${data.color ?? 'var(--cmp-border, #888)'}`,
      background: 'var(--cmp-bg, transparent)',
      fontSize: 13,
      fontWeight: data.focused ? 600 : 400,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap'
    }}
  >
    {data.name}
  </div>
);

export const SchemaRelationDiagram = ({ config }: { config: SchemaRelationDiagramConfig }) => {
  const { template, schema } = config;
  const { workspaceSlug } = useWorkspaceContext();
  const { data, isLoading, isError } = useQuery({
    queryKey: dataModelGraphKey(workspaceSlug, template, schema),
    queryFn: () =>
      orpcClient.templates.dataModelGraph({
        params: { workspace: workspaceSlug, template },
        query: { schema }
      }),
    enabled: !!workspaceSlug && !!template
  });

  if (!template) return <EmptyState title="No data model selected" />;
  if (isLoading) return <LoadingState />;
  if (isError || !data)
    return <Banner variant="error">Could not load the data model diagram.</Banner>;
  if (data.nodes.length === 0) return <EmptyState title="Nothing to show" />;

  const graph = toDependencyGraph(data, schema);
  return (
    <div style={{ height: schema ? 320 : 520, width: '100%' }}>
      <DependencyGraph
        nodes={graph.nodes}
        edges={graph.edges}
        layout="layered"
        nodeWidth={NODE_WIDTH}
        nodeHeight={NODE_HEIGHT}
        renderNode={node => <SchemaNode data={node.data} />}
      />
    </div>
  );
};
