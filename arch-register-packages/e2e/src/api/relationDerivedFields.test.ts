import { randomUUID } from 'node:crypto';
import { expect, test } from '../helpers/fixtures';
import type { TestORPCClient } from '../helpers/orpcTestClient';

const workspace = 'default';

// #3091 — derived fields on relation schemas: a relation instance carries a read-only value
// computed from its own fields (and, in the general case, the entities it connects), materialized
// on write and queryable through the ordinary relation query engine.
test.describe('relation derived fields', () => {
  const setup = async (orpc: TestORPCClient, workspace = 'default') => {
    const suffix = randomUUID();
    const endpointSchema = await orpc.schemas.create({
      params: { workspace },
      body: { name: `${suffix} endpoint` }
    });
    const inEntity = await orpc.entities.create({
      params: { workspace },
      body: { _schemaId: endpointSchema.id, _name: `${suffix} source` } as never
    });
    const outEntity = await orpc.entities.create({
      params: { workspace },
      body: { _schemaId: endpointSchema.id, _name: `${suffix} target` } as never
    });
    const relationSchema = await orpc.relationSchemas.create({
      params: { workspace },
      body: {
        name: `${suffix} flow`,
        in: { schemaIds: [endpointSchema.id] },
        out: { schemaIds: [endpointSchema.id] },
        fields: [
          { id: 'source_region', name: 'Source region', type: 'text' },
          { id: 'dest_region', name: 'Destination region', type: 'text' },
          {
            id: 'cross_boundary',
            name: 'Cross boundary',
            type: 'derived',
            requirementLevel: 'optional',
            expression:
              "relation.source_region == relation.dest_region ? 'internal' : 'cross-boundary'",
            resultType: 'text'
          }
        ]
      }
    });
    return { relationSchema, inEntity, outEntity };
  };

  test('batch updates relations in a workspace addressed by its URL slug', async ({ orpc }) => {
    const createdWorkspace = await orpc.workspaces.create({
      body: { name: 'Relation grid updates', badge: 'RG' }
    });
    const params = { workspace: createdWorkspace.url_slug };
    expect(params.workspace).not.toBe(createdWorkspace.id);
    const { relationSchema, inEntity, outEntity } = await setup(orpc, params.workspace);
    const relation = await orpc.relations.create({
      params,
      body: {
        _schemaId: relationSchema.id,
        _inEntityId: inEntity._uid,
        _outEntityId: outEntity._uid,
        source_region: 'eu',
        dest_region: 'us'
      }
    });

    const { results } = await orpc.relations.batchUpdate({
      params,
      body: {
        patches: [
          { id: relation._uid, version: relation._version, changes: { dest_region: 'eu' } },
          { id: relation._uid, version: relation._version, changes: { dest_region: 'us' } }
        ]
      }
    });

    expect(results.map(r => r.status)).toEqual(['applied', 'conflict']);
    expect(results[0]?.relation).toMatchObject({ dest_region: 'eu', cross_boundary: 'internal' });
  });

  test('materializes a derived relation field on create and update', async ({ orpc }) => {
    const { relationSchema, inEntity, outEntity } = await setup(orpc);

    const created = (await orpc.relations.create({
      params: { workspace },
      body: {
        _schemaId: relationSchema.id,
        _inEntityId: inEntity._uid,
        _outEntityId: outEntity._uid,
        source_region: 'eu',
        dest_region: 'us'
      } as never
    })) as Record<string, unknown> & { _uid: string };

    expect(created.cross_boundary).toBe('cross-boundary');

    const updated = (await orpc.relations.update({
      params: { workspace, id: created._uid },
      body: { dest_region: 'eu' } as never
    })) as Record<string, unknown>;

    expect(updated.cross_boundary).toBe('internal');
  });

  test('returns and snapshots endpoint-derived values on create and update', async ({ orpc }) => {
    const suffix = randomUUID();
    const endpointSchema = await orpc.schemas.create({
      params: { workspace },
      body: {
        name: `${suffix} endpoint`,
        fields: [{ id: 'region', name: 'Region', type: 'text' }]
      } as never
    });
    const inEntity = await orpc.entities.create({
      params: { workspace },
      body: { _schemaId: endpointSchema.id, _name: `${suffix} source`, region: 'eu' } as never
    });
    const outEntity = await orpc.entities.create({
      params: { workspace },
      body: { _schemaId: endpointSchema.id, _name: `${suffix} target`, region: 'us' } as never
    });
    const relationSchema = await orpc.relationSchemas.create({
      params: { workspace },
      body: {
        name: `${suffix} flow`,
        in: { schemaIds: [endpointSchema.id] },
        out: { schemaIds: [endpointSchema.id] },
        fields: [
          { id: 'note', name: 'Note', type: 'text' },
          {
            id: 'regions',
            name: 'Regions',
            type: 'derived',
            requirementLevel: 'optional',
            expression: "relation._in.region + '>' + relation._out.region",
            resultType: 'text'
          }
        ]
      }
    });

    const expectConsistent = async (id: string, response: Record<string, unknown>) => {
      const fetched = (await orpc.relations.get({ params: { workspace, id } })) as Record<
        string,
        unknown
      >;
      const versions = await orpc.relationVersions.list({ params: { workspace, id } });
      const latest = versions.reduce((a, b) => (b.version_number > a.version_number ? b : a));
      expect(response.regions).toBe('eu>us');
      expect(fetched.regions).toBe('eu>us');
      // The version API redacts derived fields that read endpoint entities, so only the
      // version number and the non-derived data can be compared here.
      expect(latest.version_number).toBe(response._version);
      expect(latest.state.data).toMatchObject({ note: response.note });
    };

    const created = (await orpc.relations.create({
      params: { workspace },
      body: {
        _schemaId: relationSchema.id,
        _inEntityId: inEntity._uid,
        _outEntityId: outEntity._uid,
        note: 'a'
      } as never
    })) as Record<string, unknown> & { _uid: string };
    await expectConsistent(created._uid, created);

    const updated = (await orpc.relations.update({
      params: { workspace, id: created._uid },
      body: { note: 'b' } as never
    })) as Record<string, unknown>;
    await expectConsistent(created._uid, updated);
  });

  test('exposes the derived field to the relation query engine', async ({ orpc }) => {
    const { relationSchema, inEntity, outEntity } = await setup(orpc);

    const crossBoundary = (await orpc.relations.create({
      params: { workspace },
      body: {
        _schemaId: relationSchema.id,
        _inEntityId: inEntity._uid,
        _outEntityId: outEntity._uid,
        source_region: 'eu',
        dest_region: 'us'
      } as never
    })) as { _uid: string };

    const result = await orpc.relations.query({
      params: { workspace },
      query: {
        relationQuery: JSON.stringify({
          schemaId: relationSchema.id,
          root: {
            kind: 'predicate',
            path: [],
            fieldId: 'cross_boundary',
            op: 'equals',
            value: 'cross-boundary'
          }
        }) as never
      }
    });

    expect(result.items.map(item => item['_uid'])).toContain(crossBoundary._uid);
  });

  test('rejects a direct write to a derived relation field', async ({ orpc }) => {
    const { relationSchema, inEntity, outEntity } = await setup(orpc);

    await expect(
      orpc.relations.create({
        params: { workspace },
        body: {
          _schemaId: relationSchema.id,
          _inEntityId: inEntity._uid,
          _outEntityId: outEntity._uid,
          source_region: 'eu',
          dest_region: 'us',
          cross_boundary: 'internal'
        } as never
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
