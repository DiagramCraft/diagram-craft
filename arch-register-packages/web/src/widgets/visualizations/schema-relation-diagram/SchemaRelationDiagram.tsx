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

// DependencyGraph already draws the node box; this only fills it.
const SchemaNode = ({ data }: { data: SchemaNodeData }) => (
  <>
    <span
      style={{
        flex: 'none',
        width: 10,
        height: 10,
        borderRadius: 3,
        background: data.color ?? 'var(--base-fg-dimmed)'
      }}
    />
    <span
      title={data.name}
      style={{
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        fontWeight: data.focused ? 600 : 400,
        fontStyle: data.kind === 'schema' ? 'normal' : 'italic'
      }}
    >
      {data.name}
    </span>
  </>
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
