import { describe, expect, it } from 'vitest';
import type { EntityDbResult, SchemaDbResult } from '../catalog/db/catalogDatabase';
import type { RelationDbResult, RelationSchemaDbResult } from '../catalog/db/relationDatabase';
import {
  buildEntityProjection,
  buildEntityProjectionInContext,
  createProjectionContext
} from './entityProjection';

const entity = (id: string, schemaId: string, data: Record<string, unknown>) =>
  ({
    id,
    workspace: 'workspace-1',
    public_id: id,
    slug: id,
    namespace: '',
    name: id,
    description: '',
    owner: null,
    lifecycle: null,
    target_lifecycle: null,
    target_lifecycle_date: null,
    tags: [],
    links: [],
    schema_id: schemaId,
    data,
    project_id: null,
    completeness: 0,
    created_at: new Date(0),
    updated_at: new Date(0),
    owner_name: null,
    lifecycle_label: null,
    target_lifecycle_label: null,
    schema_name: schemaId
  }) as EntityDbResult;

const schema = (id: string, fields: SchemaDbResult['fields']) =>
  ({
    id,
    workspace: 'workspace-1',
    name: id,
    description: '',
    fields,
    groups: [],
    color: null,
    icon: null,
    default_owner: null,
    key_prefix: id.slice(0, 3).toUpperCase(),
    created_at: new Date(0),
    updated_at: new Date(0)
  }) as SchemaDbResult;

describe('entity JSON projection', () => {
  it('expands generic references and typed relations for one hop', () => {
    const entities = [
      entity('domain-1', 'domain', {}),
      entity('system-1', 'system', { domain: ['domain-1'] }),
      entity('contract-1', 'contract', { annual_cost: { amount: 1200, currency: 'USD' } })
    ];
    const schemas = [
      schema('domain', [{ id: 'description', name: 'Description', type: 'text' }]),
      schema('contract', [{ id: 'annual_cost', name: 'Annual cost', type: 'currency' }]),
      schema('system', [
        {
          id: 'domain',
          name: 'Domain',
          type: 'reference',
          schemaId: 'domain',
          minCount: 0,
          maxCount: 1
        },
        {
          id: 'contracts',
          name: 'Contracts',
          type: 'typedRelation',
          relationSchemaId: 'system-contract',
          direction: 'in',
          minCount: 0,
          maxCount: -1
        }
      ])
    ];
    const relations = [
      {
        id: 'relation-1',
        workspace: 'workspace-1',
        schema_id: 'system-contract',
        schema_name: 'System contract',
        in_entity_id: 'system-1',
        in_entity_name: 'system-1',
        out_entity_id: 'contract-1',
        out_entity_name: 'contract-1',
        data: { protocol: 'Kafka' },
        owner: null
      }
    ] as unknown as RelationDbResult[];
    const relationSchemas = [
      {
        id: 'system-contract',
        workspace: 'workspace-1',
        name: 'System contract',
        description: '',
        in_schema_ids: ['system'],
        out_schema_ids: ['contract'],
        fields: [{ id: 'protocol', name: 'Protocol', type: 'text' }],
        groups: [],
        color: null,
        icon: null,
        created_at: new Date(0),
        updated_at: new Date(0)
      }
    ] as RelationSchemaDbResult[];

    expect(
      buildEntityProjection('system-1', entities, schemas, relations, relationSchemas, {
        depth: 0
      })
    ).toMatchObject({
      domain: 'domain-1',
      contracts: ['contract-1'],
      metadata: { id: 'system-1', schemaId: 'system' }
    });

    expect(
      buildEntityProjection('system-1', entities, schemas, relations, relationSchemas, {
        depth: 1
      })
    ).toMatchObject({
      domain: { metadata: { id: 'domain-1', schemaId: 'domain' } },
      contracts: [
        {
          protocol: 'Kafka',
          entity: {
            metadata: { id: 'contract-1', schemaId: 'contract' },
            annual_cost: { amount: 1200, currency: 'USD' }
          }
        }
      ]
    });
  });

  it('stops nested targets at depth zero', () => {
    const entities = [
      entity('root', 'root', { child: ['child'] }),
      entity('child', 'child', { grandchild: ['grandchild'] }),
      entity('grandchild', 'grandchild', {})
    ];
    const schemas = [
      schema('root', [
        {
          id: 'child',
          name: 'Child',
          type: 'reference',
          schemaId: 'child',
          minCount: 0,
          maxCount: 1
        }
      ]),
      schema('child', [
        {
          id: 'grandchild',
          name: 'Grandchild',
          type: 'reference',
          schemaId: 'grandchild',
          minCount: 0,
          maxCount: 1
        }
      ]),
      schema('grandchild', [])
    ];

    expect(buildEntityProjection('root', entities, schemas, [], [], { depth: 1 })).toMatchObject({
      child: { grandchild: 'grandchild', metadata: { id: 'child' } }
    });
  });

  it('exposes entities that point at the root through referrers', () => {
    const entities = [
      entity('vendor-1', 'vendor', {}),
      entity('contract-1', 'contract', { vendor: ['vendor-1'], contract_end: '2026-05-01' }),
      entity('contract-2', 'contract', { vendor: ['other'] })
    ];
    const schemas = [
      schema('vendor', []),
      schema('contract', [
        { id: 'vendor', name: 'Vendor', type: 'containment', symSchemaId: 'vendor' } as never
      ])
    ];

    const projection = buildEntityProjection('vendor-1', entities, schemas, [], [], { depth: 1 });
    const referrers = projection?.['referrers'] as Array<Record<string, unknown>>;
    expect(referrers.map(r => (r['metadata'] as { id: string }).id)).toEqual(['contract-1']);
    expect(referrers[0]?.['contract_end']).toBe('2026-05-01');
  });

  it('gives the same projection from a reused context, seeing in-place data updates', () => {
    const entities = [
      entity('vendor-1', 'vendor', {}),
      entity('contract-1', 'contract', { vendor: ['vendor-1'], total: 1 }),
      entity('contract-2', 'contract', { vendor: ['vendor-1'], total: 2 })
    ];
    const schemas = [
      schema('vendor', [{ id: 'name2', name: 'Name', type: 'text' }]),
      schema('contract', [
        {
          id: 'vendor',
          name: 'Vendor',
          type: 'reference',
          schemaId: 'vendor',
          minCount: 0,
          maxCount: 1
        },
        { id: 'total', name: 'Total', type: 'number' }
      ] as SchemaDbResult['fields'])
    ];
    const context = createProjectionContext(new Map(entities.map(e => [e.id, e])), schemas, [], []);

    const fresh = () => buildEntityProjection('vendor-1', entities, schemas, [], [], { depth: 1 });
    const reused = () => buildEntityProjectionInContext('vendor-1', context, 1);

    expect(reused()).toEqual(fresh());
    const ids = (p: Record<string, unknown> | null) =>
      (p?.['referrers'] as Array<{ metadata: { id: string } }>).map(r => r.metadata.id);
    expect(ids(reused())).toEqual(['contract-1', 'contract-2']);

    entities[0]!.data = { ...entities[0]!.data };
    entities[1]!.data = { ...entities[1]!.data, total: 10 };
    expect(reused()).toEqual(fresh());
    expect((reused()?.['referrers'] as Array<{ total: number }>)[0]?.total).toBe(10);
  });
});
