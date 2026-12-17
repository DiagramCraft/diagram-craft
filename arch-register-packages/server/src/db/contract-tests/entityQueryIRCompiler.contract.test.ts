import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { runContractSuiteAgainstBothDrivers } from './harness';
import { createFixtureWorkspace, createFixtureProject } from '../testSupport/fixtures';
import { createFixtureEntity } from '../testSupport/fixtures';
import { createFixtureUser } from '../testSupport/fixtures';
import { buildAuthorizationContext } from '@arch-register/permissions';
import type { DatabaseAdapter, DbDriver } from '../database';
import type { SchemaDbResult } from '../../domain/catalog/db/catalogDatabase';
import type { RelationSchemaDbResult } from '../../domain/catalog/db/relationDatabase';
import type { EntityQuery } from '@arch-register/api-types/entityQueryIR';
import {
  compileEntityQueryIR,
  compileEntityQueryCountIR,
  type CompiledEntityQueryOptions
} from '../../domain/catalog/entityQueryIRCompiler';
import {
  validateEntityQueryIR,
  type SchemaCatalog
} from '../../domain/catalog/entityQueryIRValidator';
import { filterConditionsToEntityQueryIR } from '../../domain/catalog/entityQueryIRMapping';
import { matchesFilterCondition } from '../../domain/catalog/dataHelpers';
import type { FilterCondition } from '@arch-register/api-types/viewContract';
import { countEntities, listEntitiesWithCount } from '../../domain/catalog/entityQueryOperations';
import { buildEntityQueryForExecution, parseEntityQuery } from '../../domain/catalog/entityQuery';
import { reconstructRelationsAsOf } from '../../domain/catalog/relationSnapshotReconstruction';
import { relationToBaseState } from '../../domain/catalog/relationHelpers';

const createSchema = async (
  db: DatabaseAdapter,
  workspace: string,
  overrides: Partial<SchemaDbResult> & { name: string }
): Promise<SchemaDbResult> => {
  const id = overrides.id ?? randomUUID();
  const now = new Date();
  return db.catalog.createSchema({
    id,
    workspace,
    name: overrides.name,
    description: '',
    fields: overrides.fields ?? [],
    groups: overrides.groups,
    color: null,
    icon: null,
    default_owner: null,
    key_prefix: id.slice(0, 8).toUpperCase(),
    created_at: now,
    updated_at: now
  });
};

const runQuery = async (
  db: DatabaseAdapter,
  driver: DbDriver,
  workspace: string,
  schemas: SchemaCatalog,
  query: EntityQuery,
  options?: CompiledEntityQueryOptions
) => {
  const validation = validateEntityQueryIR(query, schemas);
  expect(validation.ok, JSON.stringify(validation)).toBe(true);
  const { sql, params } = compileEntityQueryIR(query, schemas, driver, workspace, options);
  return db.catalog.runCompiledEntityQuery(sql, params);
};

runContractSuiteAgainstBothDrivers('entityQueryIRCompiler', (getDb, driver) => {
  it('matches root free-text across name, slug, and description', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'Component' });

    const nameMatch = await createFixtureEntity(db, workspace, schema.id, {
      name: 'Platform Service'
    });
    const slugMatch = await createFixtureEntity(db, workspace, schema.id, {
      slug: 'platform-api'
    });
    const descriptionMatch = await createFixtureEntity(db, workspace, schema.id, {
      description: 'Owned by the platform team'
    });
    await createFixtureEntity(db, workspace, schema.id, {
      name: 'Unrelated Service',
      slug: 'unrelated'
    });

    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const query: EntityQuery = {
      schemaId: schema.id,
      root: { kind: 'freeText', value: 'PLATFORM' }
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches.map(entity => entity.id)).toEqual(
      expect.arrayContaining([nameMatch.id, slugMatch.id, descriptionMatch.id])
    );
    expect(matches).toHaveLength(3);
  });

  it('folds legacy q into the IR and filters in SQL, without a second in-memory pass', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'Component' });

    const nameMatch = await createFixtureEntity(db, workspace, schema.id, {
      name: 'Platform Service'
    });
    await createFixtureEntity(db, workspace, schema.id, { name: 'Unrelated Service' });

    // Simulates the full HTTP request path (entityOrpc.ts): parse -> fold q into the IR root ->
    // execute. Exercises the fix for #2357, where `q` used to be applied as an always-on
    // in-memory post-filter after the SQL query ran, rather than folded into the query itself.
    const input = { _schemaId: schema.id, q: 'platform' };
    const parsed = parseEntityQuery(input);
    const entityQuery = buildEntityQueryForExecution(input, parsed);

    const page = await listEntitiesWithCount(db, workspace, null, {
      entityQuery,
      view: 'full',
      limit: null,
      offset: 0
    });

    expect(page.items.map(item => item._uid)).toEqual([nameMatch.id]);
    expect(page.total).toBe(1);
  });

  it('folds owner/lifecycle filters into the IR for auditOperations-style entity lookups', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'Component' });
    const now = new Date();

    const [platformTeam, dataTeam] = await db.workspace.replaceTeams(workspace, [
      {
        id: randomUUID(),
        workspace,
        name: 'Platform',
        sort_order: 0,
        color: null,
        description: '',
        created_at: now
      },
      {
        id: randomUUID(),
        workspace,
        name: 'Data',
        sort_order: 1,
        color: null,
        description: '',
        created_at: now
      }
    ]);
    const [activeState, deprecatedState] = await db.workspace.replaceLifecycleStates(workspace, [
      {
        id: randomUUID(),
        workspace,
        label: 'Active',
        color: '#000000',
        sort_order: 0,
        created_at: now
      },
      {
        id: randomUUID(),
        workspace,
        label: 'Deprecated',
        color: '#000000',
        sort_order: 1,
        created_at: now
      }
    ]);

    const match = await createFixtureEntity(db, workspace, schema.id, {
      owner: platformTeam!.id,
      lifecycle: activeState!.id
    });
    await createFixtureEntity(db, workspace, schema.id, {
      owner: platformTeam!.id,
      lifecycle: deprecatedState!.id
    });
    await createFixtureEntity(db, workspace, schema.id, {
      owner: dataTeam!.id,
      lifecycle: activeState!.id
    });

    // Mirrors auditOperations.listAuditLog's entity-id resolution for the owner/lifecycle
    // filters (issue #2356): synthesize an entityQuery instead of passing schemaId/owner/
    // lifecycle straight through, so the lookup runs via the SQL IR path.
    const input = { _schemaId: schema.id, owner: platformTeam!.id, lifecycle: activeState!.id };
    const parsed = parseEntityQuery(input);
    const entityQuery = buildEntityQueryForExecution(input, parsed);

    const matches = await listEntitiesWithCount(db, workspace, null, {
      entityQuery,
      view: 'summary',
      limit: null,
      offset: 0
    });

    expect(matches.items.map(item => item._uid)).toEqual([match.id]);
    expect(matches.total).toBe(1);
  });

  it('folds a schemaId-only filter into the IR for schemaOperations-style entity counts', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const referencedSchema = await createSchema(db, workspace, { name: 'Referenced' });
    const unreferencedSchema = await createSchema(db, workspace, { name: 'Unreferenced' });

    await createFixtureEntity(db, workspace, referencedSchema.id);
    await createFixtureEntity(db, workspace, referencedSchema.id);

    // Mirrors schemaOperations.ts's countEntities({ schemaId }) call sites (issue #2356).
    const countFor = async (schemaId: string) => {
      const input = { _schemaId: schemaId };
      const parsed = parseEntityQuery(input);
      const entityQuery = buildEntityQueryForExecution(input, parsed);
      return countEntities(db, workspace, null, { entityQuery });
    };

    expect(await countFor(referencedSchema.id)).toBe(2);
    expect(await countFor(unreferencedSchema.id)).toBe(0);
  });

  it('resolves a forward single-hop reference predicate', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);

    const techReleaseSchema = await createSchema(db, workspace, {
      name: 'Technology Release',
      fields: [{ id: 'eol_date', name: 'EOL Date', type: 'date' }]
    });
    const componentSchema = await createSchema(db, workspace, {
      name: 'Component',
      fields: [
        {
          id: 'technology_releases',
          name: 'Technology Releases',
          type: 'reference',
          schemaId: techReleaseSchema.id,
          minCount: 0,
          maxCount: -1
        }
      ]
    });

    const relEol = await createFixtureEntity(db, workspace, techReleaseSchema.id, {
      data: { eol_date: '2026-01-01' }
    });
    const relFresh = await createFixtureEntity(db, workspace, techReleaseSchema.id, {
      data: { eol_date: '2030-01-01' }
    });
    const componentAtRisk = await createFixtureEntity(db, workspace, componentSchema.id, {
      data: { technology_releases: [relEol.id] }
    });
    await createFixtureEntity(db, workspace, componentSchema.id, {
      data: { technology_releases: [relFresh.id] }
    });

    const schemas: SchemaCatalog = new Map([
      [componentSchema.id, componentSchema],
      [techReleaseSchema.id, techReleaseSchema]
    ]);

    const query: EntityQuery = {
      schemaId: componentSchema.id,
      root: {
        kind: 'predicate',
        path: [{ kind: 'forward', fieldId: 'technology_releases' }],
        fieldId: 'eol_date',
        op: 'before',
        value: '2026-06-30'
      }
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches.map(e => e.id)).toEqual([componentAtRisk.id]);
  });

  it('matches "before/after/on $now" against a date field, consistently on both dialects', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);

    const schema = await createSchema(db, workspace, {
      name: 'Component',
      fields: [{ id: 'review_date', name: 'Review Date', type: 'date' }]
    });

    const toIsoDate = (offsetDays: number): string => {
      const d = new Date();
      d.setUTCHours(0, 0, 0, 0);
      d.setUTCDate(d.getUTCDate() + offsetDays);
      return d.toISOString().slice(0, 10);
    };

    const yesterday = await createFixtureEntity(db, workspace, schema.id, {
      data: { review_date: toIsoDate(-1) }
    });
    const today = await createFixtureEntity(db, workspace, schema.id, {
      data: { review_date: toIsoDate(0) }
    });
    const in30Days = await createFixtureEntity(db, workspace, schema.id, {
      data: { review_date: toIsoDate(30) }
    });
    const in60Days = await createFixtureEntity(db, workspace, schema.id, {
      data: { review_date: toIsoDate(60) }
    });
    const sevenDaysAgo = await createFixtureEntity(db, workspace, schema.id, {
      data: { review_date: toIsoDate(-7) }
    });

    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);

    const beforeNow = await runQuery(db, driver, workspace, schemas, {
      schemaId: schema.id,
      root: {
        kind: 'predicate',
        path: [],
        fieldId: 'review_date',
        op: 'before',
        value: { $now: true }
      }
    });
    expect(beforeNow.map(e => e.id).sort()).toEqual([yesterday.id, sevenDaysAgo.id].sort());

    const afterNow = await runQuery(db, driver, workspace, schemas, {
      schemaId: schema.id,
      root: {
        kind: 'predicate',
        path: [],
        fieldId: 'review_date',
        op: 'after',
        value: { $now: true }
      }
    });
    expect(afterNow.map(e => e.id).sort()).toEqual([in30Days.id, in60Days.id].sort());

    const onNow = await runQuery(db, driver, workspace, schemas, {
      schemaId: schema.id,
      root: {
        kind: 'predicate',
        path: [],
        fieldId: 'review_date',
        op: 'on',
        value: { $now: true }
      }
    });
    expect(onNow.map(e => e.id)).toEqual([today.id]);

    // Composite "approaching within 30 days" window: after $now AND before/on $now+30d.
    const approaching = await runQuery(db, driver, workspace, schemas, {
      schemaId: schema.id,
      root: {
        kind: 'and',
        children: [
          {
            kind: 'predicate',
            path: [],
            fieldId: 'review_date',
            op: 'after',
            value: { $now: true }
          },
          {
            kind: 'predicate',
            path: [],
            fieldId: 'review_date',
            op: 'on',
            value: { $now: true, offsetDays: 30 }
          }
        ]
      }
    });
    expect(approaching.map(e => e.id)).toEqual([in30Days.id]);

    // Negative offset — "7 days ago or before".
    const beforeSevenDaysAgo = await runQuery(db, driver, workspace, schemas, {
      schemaId: schema.id,
      root: {
        kind: 'predicate',
        path: [],
        fieldId: 'review_date',
        op: 'on',
        value: { $now: true, offsetDays: -7 }
      }
    });
    expect(beforeSevenDaysAgo.map(e => e.id)).toEqual([sevenDaysAgo.id]);

    // Regression: an existing plain-literal date filter is unaffected by the $now support.
    const literalBefore = await runQuery(db, driver, workspace, schemas, {
      schemaId: schema.id,
      root: {
        kind: 'predicate',
        path: [],
        fieldId: 'review_date',
        op: 'before',
        value: toIsoDate(0)
      }
    });
    expect(literalBefore.map(e => e.id).sort()).toEqual([yesterday.id, sevenDaysAgo.id].sort());
  });

  it('resolves a backward single-hop with an explicit ownerSchemaId', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);

    const domainSchema = await createSchema(db, workspace, { name: 'Domain' });
    const systemSchema = await createSchema(db, workspace, {
      name: 'System',
      fields: [
        {
          id: 'domain',
          name: 'Domain',
          type: 'containment',
          schemaId: domainSchema.id,
          minCount: 0,
          maxCount: 1
        }
      ]
    });

    const domainMatch = await createFixtureEntity(db, workspace, domainSchema.id);
    await createFixtureEntity(db, workspace, domainSchema.id);
    const systemMatch = await createFixtureEntity(db, workspace, systemSchema.id, {
      data: { domain: [domainMatch.id] }
    });

    const schemas: SchemaCatalog = new Map([
      [domainSchema.id, domainSchema],
      [systemSchema.id, systemSchema]
    ]);

    const query: EntityQuery = {
      schemaId: domainSchema.id,
      root: {
        kind: 'predicate',
        path: [{ kind: 'backward', fieldId: 'domain', ownerSchemaId: systemSchema.id }],
        fieldId: '_id',
        op: 'equals',
        value: systemMatch.id
      }
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches.map(e => e.id)).toEqual([domainMatch.id]);
  });

  it('aggregates a backward projection across every owner row, not just one (#3040)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);

    const domainSchema = await createSchema(db, workspace, { name: 'Domain' });
    const systemSchema = await createSchema(db, workspace, {
      name: 'System',
      fields: [
        {
          id: 'domain',
          name: 'Domain',
          type: 'containment',
          schemaId: domainSchema.id,
          minCount: 0,
          maxCount: 1
        }
      ]
    });

    const domain = await createFixtureEntity(db, workspace, domainSchema.id);
    const firstSystem = await createFixtureEntity(db, workspace, systemSchema.id, {
      data: { domain: [domain.id] }
    });
    const secondSystem = await createFixtureEntity(db, workspace, systemSchema.id, {
      data: { domain: [domain.id] }
    });

    const schemas: SchemaCatalog = new Map([
      [domainSchema.id, domainSchema],
      [systemSchema.id, systemSchema]
    ]);

    const query: EntityQuery = {
      schemaId: domainSchema.id,
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'equals', value: domain.id },
      projections: [
        {
          path: [{ kind: 'backward', fieldId: 'domain', ownerSchemaId: systemSchema.id }],
          fieldId: '_id',
          alias: 'systems'
        }
      ]
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches).toHaveLength(1);
    const projected = matches[0]!.projections!.systems as string[];
    expect(new Set(projected)).toEqual(new Set([firstSystem.id, secondSystem.id]));
  });

  it('correlates a multi-hop path projection, unlike independent per-depth projections (#3040)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);

    const domainSchema = await createSchema(db, workspace, { name: 'Domain' });
    const systemSchema = await createSchema(db, workspace, {
      name: 'System',
      fields: [
        {
          id: 'domain',
          name: 'Domain',
          type: 'containment',
          schemaId: domainSchema.id,
          minCount: 0,
          maxCount: 1
        }
      ]
    });
    const componentSchema = await createSchema(db, workspace, {
      name: 'Component',
      fields: [
        {
          id: 'system',
          name: 'System',
          type: 'containment',
          schemaId: systemSchema.id,
          minCount: 0,
          maxCount: 1
        }
      ]
    });

    const domain = await createFixtureEntity(db, workspace, domainSchema.id, {
      name: 'Identity Platform'
    });
    const systemA = await createFixtureEntity(db, workspace, systemSchema.id, {
      name: 'API Gateway',
      data: { domain: [domain.id] }
    });
    const systemB = await createFixtureEntity(db, workspace, systemSchema.id, {
      name: 'Feature Flag Service',
      data: { domain: [domain.id] }
    });
    const componentA = await createFixtureEntity(db, workspace, componentSchema.id, {
      name: 'Gateway Router',
      data: { system: [systemA.id] }
    });
    const componentB = await createFixtureEntity(db, workspace, componentSchema.id, {
      name: 'Flag Evaluator',
      data: { system: [systemB.id] }
    });

    const schemas: SchemaCatalog = new Map([
      [domainSchema.id, domainSchema],
      [systemSchema.id, systemSchema],
      [componentSchema.id, componentSchema]
    ]);

    const query: EntityQuery = {
      schemaId: domainSchema.id,
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'equals', value: domain.id },
      projections: [
        {
          path: [
            { kind: 'backward', fieldId: 'domain', ownerSchemaId: systemSchema.id },
            { kind: 'backward', fieldId: 'system', ownerSchemaId: componentSchema.id }
          ],
          fieldId: '_id',
          alias: 'path',
          includePath: true
        }
      ]
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches).toHaveLength(1);
    const paths = matches[0]!.projections!.path as Array<
      Array<{ id: string; name: string; schemaId: string }>
    >;
    const bySystem = new Map(paths.map(path => [path[0]!.id, path[1]!]));
    expect(bySystem.get(systemA.id)).toEqual({
      id: componentA.id,
      name: 'Gateway Router',
      schemaId: componentSchema.id
    });
    expect(bySystem.get(systemB.id)).toEqual({
      id: componentB.id,
      name: 'Flag Evaluator',
      schemaId: componentSchema.id
    });
    expect(paths.every(path => path[0]!.schemaId === systemSchema.id)).toBe(true);
    expect(
      paths.every(
        path => path[0]!.name === 'API Gateway' || path[0]!.name === 'Feature Flag Service'
      )
    ).toBe(true);
  });

  it('returns a single-hop backward path projection across every root, not just a filtered one (#3040-map)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);

    const domainSchema = await createSchema(db, workspace, { name: 'Domain' });
    const systemSchema = await createSchema(db, workspace, {
      name: 'System',
      fields: [
        {
          id: 'domain',
          name: 'Domain',
          type: 'containment',
          schemaId: domainSchema.id,
          minCount: 0,
          maxCount: 1
        }
      ]
    });

    const domainA = await createFixtureEntity(db, workspace, domainSchema.id, {
      name: 'Identity Platform'
    });
    const domainB = await createFixtureEntity(db, workspace, domainSchema.id, {
      name: 'Payments'
    });
    await createFixtureEntity(db, workspace, systemSchema.id, {
      name: 'API Gateway',
      data: { domain: [domainA.id] }
    });
    await createFixtureEntity(db, workspace, systemSchema.id, {
      name: 'Ledger Service',
      data: { domain: [domainB.id] }
    });

    const schemas: SchemaCatalog = new Map([
      [domainSchema.id, domainSchema],
      [systemSchema.id, systemSchema]
    ]);

    // Mirrors Map's root fetch: no root-id filter, matching every Domain, exactly like the
    // "Level 1 = every entity matching the current filter" root query.
    const query: EntityQuery = {
      schemaId: domainSchema.id,
      root: { kind: 'and', children: [] },
      projections: [
        {
          path: [{ kind: 'backward', fieldId: 'domain', ownerSchemaId: systemSchema.id }],
          fieldId: '_id',
          alias: 'path',
          includePath: true
        }
      ]
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches).toHaveLength(2);
    const pathsByDomainName = new Map(
      matches.map(match => [
        match.name,
        match.projections!.path as Array<Array<{ id: string; name: string; schemaId: string }>>
      ])
    );
    expect(pathsByDomainName.get('Identity Platform')?.map(path => path[0]!.name)).toEqual([
      'API Gateway'
    ]);
    expect(pathsByDomainName.get('Payments')?.map(path => path[0]!.name)).toEqual([
      'Ledger Service'
    ]);
  });

  // #3024: a path projection's hop is validated through the same `validatePathSteps` machinery
  // as any other path (predicate/relationExists), so a field-group-restricted hop field is
  // treated as unknown for a path query too, not just for filters.
  it('rejects a path projection whose hop field is field-group-restricted (#3024)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const user = await createFixtureUser(db);

    const domainSchema = await createSchema(db, workspace, { name: 'Domain' });
    const systemSchema = await createSchema(db, workspace, {
      name: 'System',
      fields: [
        {
          id: 'domain',
          name: 'Domain',
          type: 'containment',
          schemaId: domainSchema.id,
          minCount: 0,
          maxCount: 1,
          groupId: 'restricted'
        }
      ],
      groups: [
        { id: 'restricted', name: 'Restricted', accessControl: { teamIds: ['team-restricted'] } }
      ]
    });

    const domain = await createFixtureEntity(db, workspace, domainSchema.id, {
      name: 'Identity Platform'
    });
    const system = await createFixtureEntity(db, workspace, systemSchema.id, {
      name: 'API Gateway',
      data: { domain: [domain.id] }
    });

    const schemas: SchemaCatalog = new Map([
      [domainSchema.id, domainSchema],
      [systemSchema.id, systemSchema]
    ]);
    const noAccess = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: 'editor',
      teamAssignments: [],
      schemas: [domainSchema, systemSchema],
      entities: [domain, system],
      grants: []
    });

    const query: EntityQuery = {
      schemaId: domainSchema.id,
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'equals', value: domain.id },
      projections: [
        {
          path: [{ kind: 'backward', fieldId: 'domain', ownerSchemaId: systemSchema.id }],
          fieldId: '_id',
          alias: 'path',
          includePath: true
        }
      ]
    };

    const restrictedValidation = validateEntityQueryIR(query, schemas, noAccess);
    expect(restrictedValidation.ok).toBe(false);

    const viewer = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: 'editor',
      teamAssignments: [{ teamId: 'team-restricted', role: 'team_reviewer' }],
      schemas: [domainSchema, systemSchema],
      entities: [domain, system],
      grants: []
    });
    const viewerValidation = validateEntityQueryIR(query, schemas, viewer);
    expect(viewerValidation.ok, JSON.stringify(viewerValidation)).toBe(true);
  });

  // #3024: a path hop's target entity that the caller has no view grant for must never surface
  // in the path's node list - the SCOPE_CTE join every hop is compiled against must exclude it,
  // the same as it would for a non-path list/detail query.
  it('excludes an entity-level-restricted hop target from a path projection (#3024)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const user = await createFixtureUser(db);

    const domainSchema = await createSchema(db, workspace, { name: 'Domain' });
    const systemSchema = await createSchema(db, workspace, {
      name: 'System',
      fields: [
        {
          id: 'domain',
          name: 'Domain',
          type: 'containment',
          schemaId: domainSchema.id,
          minCount: 0,
          maxCount: 1
        }
      ]
    });

    const domain = await createFixtureEntity(db, workspace, domainSchema.id, {
      name: 'Identity Platform'
    });
    const allowed = await createFixtureEntity(db, workspace, systemSchema.id, {
      name: 'API Gateway',
      data: { domain: [domain.id] }
    });
    const denied = await createFixtureEntity(db, workspace, systemSchema.id, {
      name: 'Ledger Service',
      data: { domain: [domain.id] }
    });
    const grantFor = (entityId: string) =>
      db.catalog.replaceEntityGrants(workspace, entityId, [
        {
          id: randomUUID(),
          workspace,
          entity_id: entityId,
          principal_type: 'user',
          principal_id: user.id,
          role: 'editor',
          applies_to: 'self',
          created_at: new Date()
        }
      ]);
    // Grants the root (domain) and the one system that should be reachable, but not the other
    // system - so a leak here can only come from the path hop join itself, not from the root
    // query being unscoped too.
    const grants = [...(await grantFor(domain.id)), ...(await grantFor(allowed.id))];
    const authCtx = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: null,
      schemas: [domainSchema, systemSchema],
      entities: [domain, allowed, denied],
      grants
    });

    const schemas: SchemaCatalog = new Map([
      [domainSchema.id, domainSchema],
      [systemSchema.id, systemSchema]
    ]);
    const query: EntityQuery = {
      schemaId: domainSchema.id,
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'equals', value: domain.id },
      projections: [
        {
          path: [{ kind: 'backward', fieldId: 'domain', ownerSchemaId: systemSchema.id }],
          fieldId: '_id',
          alias: 'path',
          includePath: true
        }
      ]
    };

    const validation = validateEntityQueryIR(query, schemas, authCtx);
    expect(validation.ok, JSON.stringify(validation)).toBe(true);

    // Entity-level view scoping (as opposed to field-group scrubbing) is applied by
    // `listEntitiesWithCount`'s `buildEntityViewPermissionScope(authCtx)` wiring, not merely by
    // passing `authCtx` to `compileEntityQueryIR` directly - matches how Traceability/Map's
    // actual list queries reach the server (via `listEntitiesWithCount`), not the raw compiler.
    const page = await listEntitiesWithCount(db, workspace, authCtx, {
      entityQuery: query,
      view: 'full'
    });

    expect(page.items).toHaveLength(1);
    const paths = page.items[0]!._projections!.path as Array<
      Array<{ id: string; name: string; schemaId: string }>
    >;
    expect(paths.map(path => path[0]!.id)).toEqual([allowed.id]);
    expect(paths.map(path => path[0]!.id)).not.toContain(denied.id);
  });

  it('scopes a bracketed filter to the same existential witness (§4.3)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);

    const technologySchema = await createSchema(db, workspace, { name: 'Technology' });
    const techReleaseSchema = await createSchema(db, workspace, {
      name: 'Technology Release',
      fields: [
        { id: 'release_cycle', name: 'Release Cycle', type: 'text' },
        {
          id: 'technology',
          name: 'Technology',
          type: 'containment',
          schemaId: technologySchema.id,
          minCount: 1,
          maxCount: 1
        }
      ]
    });
    const componentSchema = await createSchema(db, workspace, {
      name: 'Component',
      fields: [
        {
          id: 'technology_releases',
          name: 'Technology Releases',
          type: 'reference',
          schemaId: techReleaseSchema.id,
          minCount: 0,
          maxCount: -1
        }
      ]
    });

    const go = await createFixtureEntity(db, workspace, technologySchema.id, { slug: 'go' });
    const python = await createFixtureEntity(db, workspace, technologySchema.id, {
      slug: 'python'
    });

    // A single release satisfying both conditions at once.
    const relGoOld = await createFixtureEntity(db, workspace, techReleaseSchema.id, {
      data: { release_cycle: '1.5', technology: [go.id] }
    });
    // Two releases that each satisfy exactly one condition, on different technologies.
    const relGoNew = await createFixtureEntity(db, workspace, techReleaseSchema.id, {
      data: { release_cycle: '4.0', technology: [go.id] }
    });
    const relPythonOld = await createFixtureEntity(db, workspace, techReleaseSchema.id, {
      data: { release_cycle: '1.0', technology: [python.id] }
    });

    const singleWitnessComponent = await createFixtureEntity(db, workspace, componentSchema.id, {
      data: { technology_releases: [relGoOld.id] }
    });
    const splitWitnessComponent = await createFixtureEntity(db, workspace, componentSchema.id, {
      data: { technology_releases: [relGoNew.id, relPythonOld.id] }
    });

    const schemas: SchemaCatalog = new Map([
      [technologySchema.id, technologySchema],
      [techReleaseSchema.id, techReleaseSchema],
      [componentSchema.id, componentSchema]
    ]);

    const independentQuery: EntityQuery = {
      schemaId: componentSchema.id,
      root: {
        kind: 'and',
        children: [
          {
            kind: 'predicate',
            path: [{ kind: 'forward', fieldId: 'technology_releases' }],
            fieldId: 'release_cycle',
            op: 'lt',
            value: 2
          },
          {
            kind: 'predicate',
            path: [
              { kind: 'forward', fieldId: 'technology_releases' },
              { kind: 'forward', fieldId: 'technology' }
            ],
            fieldId: '_slug',
            op: 'equals',
            value: 'go'
          }
        ]
      }
    };
    const independentMatches = await runQuery(db, driver, workspace, schemas, independentQuery);
    expect(new Set(independentMatches.map(e => e.id))).toEqual(
      new Set([singleWitnessComponent.id, splitWitnessComponent.id])
    );

    const scopedQuery: EntityQuery = {
      schemaId: componentSchema.id,
      root: {
        kind: 'relationExists',
        path: [
          {
            kind: 'forward',
            fieldId: 'technology_releases',
            filter: {
              kind: 'and',
              children: [
                {
                  kind: 'predicate',
                  path: [],
                  fieldId: 'release_cycle',
                  op: 'lt',
                  value: 2
                },
                {
                  kind: 'predicate',
                  path: [{ kind: 'forward', fieldId: 'technology' }],
                  fieldId: '_slug',
                  op: 'equals',
                  value: 'go'
                }
              ]
            }
          }
        ]
      }
    };
    const scopedMatches = await runQuery(db, driver, workspace, schemas, scopedQuery);
    expect(scopedMatches.map(e => e.id)).toEqual([singleWitnessComponent.id]);
  });

  it('terminates a traversal branch that would otherwise exceed MAX_PATH_HOPS', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'Lonely' });
    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);

    const tooDeep: EntityQuery = {
      schemaId: schema.id,
      root: {
        kind: 'relationExists',
        path: Array.from({ length: 7 }, () => ({ kind: 'forward' as const, fieldId: 'self' }))
      }
    };

    const validation = validateEntityQueryIR(tooDeep, schemas);
    expect(validation.ok).toBe(false);
  });

  it("matches today's flat FilterCondition[] evaluation via the degenerate mapping", async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, {
      name: 'Technology',
      fields: [{ id: 'category', name: 'Category', type: 'text' }]
    });

    const matching = await createFixtureEntity(db, workspace, schema.id, {
      data: { category: 'framework' }
    });
    const other = await createFixtureEntity(db, workspace, schema.id, {
      data: { category: 'library' }
    });

    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const conditions: FilterCondition[] = [
      { fieldId: 'category', op: 'equals', value: 'framework' }
    ];

    const irQuery = filterConditionsToEntityQueryIR(schema.id, null, conditions);
    const irMatches = await runQuery(db, driver, workspace, schemas, irQuery);

    const flatMatches = [matching, other].filter(entity =>
      conditions.every(c => matchesFilterCondition(entity, c, null))
    );

    expect(new Set(irMatches.map(e => e.id))).toEqual(new Set(flatMatches.map(e => e.id)));
    expect(irMatches.map(e => e.id)).toEqual([matching.id]);
  });

  it('matches the legacy evaluator for _completeness predicates mapped through the legacy path', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'Technology' });

    const complete = await createFixtureEntity(db, workspace, schema.id, {
      completeness: 90
    });
    const incomplete = await createFixtureEntity(db, workspace, schema.id, {
      completeness: 30
    });

    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const conditions: FilterCondition[] = [{ fieldId: '_completeness', op: 'lt', value: 50 }];

    const irQuery = filterConditionsToEntityQueryIR(schema.id, null, conditions);
    const irMatches = await runQuery(db, driver, workspace, schemas, irQuery);

    const flatMatches = [complete, incomplete].filter(entity =>
      conditions.every(c => matchesFilterCondition(entity, c, entity.completeness))
    );

    expect(new Set(irMatches.map(e => e.id))).toEqual(new Set(flatMatches.map(e => e.id)));
    expect(irMatches.map(e => e.id)).toEqual([incomplete.id]);
  });

  it('compiles _assessment:<fieldId> conditions mapped through the legacy path to a matching SQL filter', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const project = await createFixtureProject(db, workspace);
    const schema = await createSchema(db, workspace, { name: 'Technology' });

    const highRisk = await createFixtureEntity(db, workspace, schema.id);
    const lowRisk = await createFixtureEntity(db, workspace, schema.id);

    const assessment = await db.project.assessments.createAssessment({
      id: randomUUID(),
      workspace,
      project_id: project.id,
      name: 'Risk Assessment',
      description: '',
      status: 'open',
      mode: 'fields',
      scope: [schema.id],
      scope_conditions: [],
      groups: [],
      assigned_team_ids: [],
      due_at: null,
      recurrence: { type: 'none' },
      response_window_days: null,
      current_occurrence: 1,
      pending_occurrence_job_run_id: null,
      next_occurrence_at: null,
      fields: [
        { id: 'riskLevel', label: 'Risk Level', requirementLevel: 'required', type: 'rating' }
      ],
      created_at: new Date(),
      updated_at: new Date()
    });

    await db.project.assessmentResponses.upsertAssessmentResponse({
      workspace,
      assessment_id: assessment.id,
      entity_id: highRisk.id,
      occurrence: 1,
      values: { riskLevel: 4 },
      updated_by: null
    });
    await db.project.assessmentResponses.upsertAssessmentResponse({
      workspace,
      assessment_id: assessment.id,
      entity_id: lowRisk.id,
      occurrence: 1,
      values: { riskLevel: 1 },
      updated_by: null
    });

    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const conditions: FilterCondition[] = [
      { fieldId: '_assessment:riskLevel', op: 'gt', value: 2 }
    ];

    const irQuery = filterConditionsToEntityQueryIR(schema.id, assessment.id, conditions);
    const irMatches = await runQuery(db, driver, workspace, schemas, irQuery);

    expect(irMatches.map(e => e.id)).toEqual([highRisk.id]);
  });

  it('joins assessment_response for _assessment/_assessment:<fieldId> predicates', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const project = await createFixtureProject(db, workspace);
    const schema = await createSchema(db, workspace, {
      name: 'Technology',
      fields: [{ id: 'category', name: 'Category', type: 'text' }]
    });

    const highRisk = await createFixtureEntity(db, workspace, schema.id);
    const lowRisk = await createFixtureEntity(db, workspace, schema.id);
    const noResponse = await createFixtureEntity(db, workspace, schema.id);

    const assessment = await db.project.assessments.createAssessment({
      id: randomUUID(),
      workspace,
      project_id: project.id,
      name: 'Risk Assessment',
      description: '',
      status: 'open',
      mode: 'fields',
      scope: [schema.id],
      scope_conditions: [],
      groups: [],
      assigned_team_ids: [],
      due_at: null,
      recurrence: { type: 'none' },
      response_window_days: null,
      current_occurrence: 1,
      pending_occurrence_job_run_id: null,
      next_occurrence_at: null,
      fields: [
        { id: 'riskLevel', label: 'Risk Level', requirementLevel: 'required', type: 'rating' }
      ],
      created_at: new Date(),
      updated_at: new Date()
    });

    await db.project.assessmentResponses.upsertAssessmentResponse({
      workspace,
      assessment_id: assessment.id,
      entity_id: highRisk.id,
      occurrence: 1,
      values: { riskLevel: 4 },
      updated_by: null
    });
    await db.project.assessmentResponses.upsertAssessmentResponse({
      workspace,
      assessment_id: assessment.id,
      entity_id: lowRisk.id,
      occurrence: 1,
      values: { riskLevel: 1 },
      updated_by: null
    });

    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);

    const presenceQuery: EntityQuery = {
      schemaId: schema.id,
      assessmentId: assessment.id,
      root: { kind: 'predicate', path: [], fieldId: '_assessment', op: 'not_empty', value: null }
    };
    const presenceMatches = await runQuery(db, driver, workspace, schemas, presenceQuery);
    expect(new Set(presenceMatches.map(e => e.id))).toEqual(new Set([highRisk.id, lowRisk.id]));
    expect(presenceMatches.some(e => e.id === noResponse.id)).toBe(false);

    const fieldQuery: EntityQuery = {
      schemaId: schema.id,
      assessmentId: assessment.id,
      root: {
        kind: 'predicate',
        path: [],
        fieldId: '_assessment:riskLevel',
        op: 'gt',
        value: 2
      }
    };
    const fieldMatches = await runQuery(db, driver, workspace, schemas, fieldQuery);
    expect(fieldMatches.map(e => e.id)).toEqual([highRisk.id]);
  });

  it('only joins assessment responses from the current occurrence', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const project = await createFixtureProject(db, workspace);
    const schema = await createSchema(db, workspace, {
      name: 'Technology',
      fields: [{ id: 'category', name: 'Category', type: 'text' }]
    });

    const staleOnly = await createFixtureEntity(db, workspace, schema.id);
    const bothCycles = await createFixtureEntity(db, workspace, schema.id);
    const currentOnly = await createFixtureEntity(db, workspace, schema.id);

    const assessment = await db.project.assessments.createAssessment({
      id: randomUUID(),
      workspace,
      project_id: project.id,
      name: 'Risk Assessment',
      description: '',
      status: 'open',
      mode: 'fields',
      scope: [schema.id],
      scope_conditions: [],
      groups: [],
      assigned_team_ids: [],
      due_at: null,
      recurrence: { type: 'none' },
      response_window_days: null,
      current_occurrence: 2,
      pending_occurrence_job_run_id: null,
      next_occurrence_at: null,
      fields: [
        { id: 'riskLevel', label: 'Risk Level', requirementLevel: 'required', type: 'rating' }
      ],
      created_at: new Date(),
      updated_at: new Date()
    });

    const respond = (entityId: string, occurrence: number, riskLevel: number) =>
      db.project.assessmentResponses.upsertAssessmentResponse({
        workspace,
        assessment_id: assessment.id,
        entity_id: entityId,
        occurrence,
        values: { riskLevel },
        updated_by: null
      });
    await respond(staleOnly.id, 1, 4);
    await respond(bothCycles.id, 1, 4);
    await respond(bothCycles.id, 2, 1);
    await respond(currentOnly.id, 2, 4);

    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);

    // Presence: a cycle-1 response alone does not count, and no entity is duplicated
    const presenceMatches = await runQuery(db, driver, workspace, schemas, {
      schemaId: schema.id,
      assessmentId: assessment.id,
      root: { kind: 'predicate', path: [], fieldId: '_assessment', op: 'not_empty', value: null }
    });
    expect(presenceMatches.map(e => e.id).sort()).toEqual([bothCycles.id, currentOnly.id].sort());

    const emptyMatches = await runQuery(db, driver, workspace, schemas, {
      schemaId: schema.id,
      assessmentId: assessment.id,
      root: { kind: 'predicate', path: [], fieldId: '_assessment', op: 'empty', value: null }
    });
    expect(emptyMatches.map(e => e.id)).toEqual([staleOnly.id]);

    // Field filter: only the current-occurrence value is considered
    const fieldMatches = await runQuery(db, driver, workspace, schemas, {
      schemaId: schema.id,
      assessmentId: assessment.id,
      root: { kind: 'predicate', path: [], fieldId: '_assessment:riskLevel', op: 'gt', value: 2 }
    });
    expect(fieldMatches.map(e => e.id)).toEqual([currentOnly.id]);

    // Temporal queries use the current occurrence as well
    const temporalMatches = await runQuery(db, driver, workspace, schemas, {
      schemaId: schema.id,
      assessmentId: assessment.id,
      asOf: new Date(Date.now() + 60_000).toISOString(),
      root: { kind: 'predicate', path: [], fieldId: '_assessment', op: 'not_empty', value: null }
    });
    expect(temporalMatches.map(e => e.id).sort()).toEqual([bothCycles.id, currentOnly.id].sort());
  });

  it('applies project membership intervals to asOf project scope', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const project = await createFixtureProject(db, workspace);
    const schema = await createSchema(db, workspace, { name: 'Technology' });
    const at = (day: number) => new Date(Date.UTC(2025, 0, day));

    let entityId: string;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(at(1));
      entityId = (await createFixtureEntity(db, workspace, schema.id)).id;
      vi.setSystemTime(at(3));
      await db.project.projectEntities.addProjectEntity({
        workspace,
        project_id: project.id,
        entity_id: entityId,
        entity_type_id: null,
        created_at: new Date()
      });
      vi.setSystemTime(at(5));
      await db.project.projectEntities.removeProjectEntity(workspace, project.id, entityId);
      vi.setSystemTime(at(7));
      await db.project.projectEntities.addProjectEntity({
        workspace,
        project_id: project.id,
        entity_id: entityId,
        entity_type_id: null,
        created_at: new Date()
      });
    } finally {
      vi.useRealTimers();
    }

    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const idsAt = async (day: number) =>
      (
        await runQuery(db, driver, workspace, schemas, {
          projectId: project.id,
          projectScope: 'project',
          schemaId: schema.id,
          asOf: at(day).toISOString(),
          root: { kind: 'predicate', path: [], fieldId: '_id', op: 'not_empty', value: null }
        })
      ).map(entity => entity.id);

    expect(await idsAt(2)).toEqual([]);
    expect(await idsAt(4)).toEqual([entityId]);
    expect(await idsAt(6)).toEqual([]);
    expect(await idsAt(8)).toEqual([entityId]);
  });

  it('applies live project scope inside the compiler CTE', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const project = await createFixtureProject(db, workspace);
    const schema = await createSchema(db, workspace, { name: 'Technology' });
    const globalEntity = await createFixtureEntity(db, workspace, schema.id);
    const projectEntity = await createFixtureEntity(db, workspace, schema.id, {
      project_id: project.id
    });
    const linkedEntity = await createFixtureEntity(db, workspace, schema.id);
    await db.project.projectEntities.addProjectEntity({
      workspace,
      project_id: project.id,
      entity_id: linkedEntity.id,
      entity_type_id: null,
      created_at: new Date()
    });
    const otherProject = await createFixtureProject(db, workspace);
    const otherProjectEntity = await createFixtureEntity(db, workspace, schema.id, {
      project_id: otherProject.id
    });
    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const query: EntityQuery = {
      projectId: project.id,
      projectScope: 'project',
      schemaId: schema.id,
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'not_empty', value: null }
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches.map(entity => entity.id)).toEqual(
      expect.arrayContaining([projectEntity.id, linkedEntity.id])
    );
    expect(matches.map(entity => entity.id)).not.toContain(globalEntity.id);
    expect(matches.map(entity => entity.id)).not.toContain(otherProjectEntity.id);

    const allMatches = await runQuery(db, driver, workspace, schemas, {
      ...query,
      projectScope: 'all'
    });
    expect(allMatches.map(entity => entity.id).sort()).toEqual(
      [globalEntity.id, projectEntity.id, linkedEntity.id].sort()
    );
    expect(allMatches.map(entity => entity.id)).not.toContain(otherProjectEntity.id);
  });

  it('reconstructs historical state from entity_version in SQL', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, {
      name: 'Technology',
      fields: [{ id: 'category', name: 'Category', type: 'text' }]
    });
    const entity = await createFixtureEntity(db, workspace, schema.id, {
      name: 'Live name'
    });
    const historicalDate = new Date('2026-01-02T00:00:00.000Z');
    await db.catalog.createEntityVersion({
      id: randomUUID(),
      workspace,
      record_id: entity.id,
      version_number: 1,
      kind: 'autosave',
      commit_message: null,
      created_at: new Date('2026-01-01T00:00:00.000Z'),
      created_by: null,
      state: {
        id: entity.id,
        public_id: entity.public_id,
        slug: entity.slug,
        namespace: entity.namespace,
        name: 'Historical name',
        description: entity.description,
        schema_id: schema.id,
        data: { category: 'historical' },
        tags: [],
        links: [],
        project_id: null,
        version: 1,
        created_at: entity.created_at.toISOString(),
        updated_at: historicalDate.toISOString()
      },
      applied_case_revision_id: null
    });
    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const query: EntityQuery = {
      asOf: historicalDate.toISOString(),
      schemaId: schema.id,
      root: {
        kind: 'predicate',
        path: [],
        fieldId: 'category',
        op: 'equals',
        value: 'historical'
      }
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches.map(result => result.name)).toEqual(['Historical name']);
  });

  it('uses the live row as an SQL baseline when no entity version exists', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'Technology' });
    const entity = await createFixtureEntity(db, workspace, schema.id);
    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const query: EntityQuery = {
      asOf: '2030-01-01T00:00:00.000Z',
      schemaId: schema.id,
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'equals', value: entity.id }
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches.map(result => result.id)).toEqual([entity.id]);
  });

  it('applies active future changes and respects project case scope', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const project = await createFixtureProject(db, workspace);
    const user = await createFixtureUser(db);
    const schema = await createSchema(db, workspace, { name: 'Technology' });
    const entity = await createFixtureEntity(db, workspace, schema.id, {
      name: 'Current name'
    });
    await db.catalog.createEntityVersion({
      id: randomUUID(),
      workspace,
      record_id: entity.id,
      version_number: 1,
      kind: 'autosave',
      commit_message: null,
      created_at: new Date('2026-01-01T00:00:00.000Z'),
      created_by: null,
      state: {
        id: entity.id,
        public_id: entity.public_id,
        slug: entity.slug,
        namespace: entity.namespace,
        name: entity.name,
        description: entity.description,
        schema_id: schema.id,
        data: {},
        tags: [],
        links: [],
        project_id: null,
        version: 1,
        created_at: entity.created_at.toISOString(),
        updated_at: entity.updated_at.toISOString()
      },
      applied_case_revision_id: null
    });
    await db.changeCase.createCase({
      id: randomUUID(),
      workspace,
      project_id: project.id,
      name: 'planned rename',
      description: null,
      effective_date: '2030-01-01',
      milestone_id: null,
      message: 'planned rename',
      created_by: user.id,
      created_at: new Date('2026-01-02T00:00:00.000Z'),
      members: [
        {
          entity_id: entity.id,
          base_version: 1,
          base_state: { name: entity.name },
          proposed_state: { name: 'Future name' },
          diff: {}
        }
      ]
    });
    await db.project.projectEntities.addProjectEntity({
      workspace,
      project_id: project.id,
      entity_id: entity.id,
      entity_type_id: null,
      created_at: new Date('2026-01-02T00:00:00.000Z')
    });
    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const query: EntityQuery = {
      asOf: '2030-02-01T00:00:00.000Z',
      projectId: project.id,
      projectScope: 'project',
      schemaId: schema.id,
      root: { kind: 'predicate', path: [], fieldId: '_name', op: 'equals', value: 'Future name' }
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches.map(result => result.id)).toEqual([entity.id]);
  });

  it('returns scalar projections and reuses the filtered relation path', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const releaseSchema = await createSchema(db, workspace, {
      name: 'Technology Release',
      fields: [
        { id: 'eol_date', name: 'EOL Date', type: 'date' },
        { id: 'latest_version', name: 'Latest Version', type: 'text' }
      ]
    });
    const componentSchema = await createSchema(db, workspace, {
      name: 'Component',
      fields: [
        {
          id: 'technology_releases',
          name: 'Technology Releases',
          type: 'reference',
          schemaId: releaseSchema.id,
          minCount: 0,
          maxCount: 1
        }
      ]
    });
    const release = await createFixtureEntity(db, workspace, releaseSchema.id, {
      data: { eol_date: '2026-01-01', latest_version: '1.2.3' }
    });
    const component = await createFixtureEntity(db, workspace, componentSchema.id, {
      data: { technology_releases: [release.id] }
    });
    const schemas: SchemaCatalog = new Map([
      [releaseSchema.id, releaseSchema],
      [componentSchema.id, componentSchema]
    ]);
    const query: EntityQuery = {
      schemaId: componentSchema.id,
      root: {
        kind: 'predicate',
        path: [{ kind: 'forward', fieldId: 'technology_releases' }],
        fieldId: 'eol_date',
        op: 'before',
        value: '2026-06-30'
      },
      projections: [
        {
          path: [{ kind: 'forward', fieldId: 'technology_releases' }],
          fieldId: 'eol_date',
          alias: 'eol'
        },
        {
          path: [{ kind: 'forward', fieldId: 'technology_releases' }],
          fieldId: 'latest_version'
        }
      ]
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches).toHaveLength(1);
    expect(matches[0]!.id).toBe(component.id);
    expect(matches[0]!.projections).toEqual({
      eol: '2026-01-01',
      'technology_releases.latest_version': '1.2.3'
    });
  });

  it('aggregates multi-valued projections and hides invisible related entities', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const releaseSchema = await createSchema(db, workspace, {
      name: 'Technology Release',
      fields: [{ id: 'eol_date', name: 'EOL Date', type: 'date' }]
    });
    const componentSchema = await createSchema(db, workspace, {
      name: 'Component',
      fields: [
        {
          id: 'technology_releases',
          name: 'Technology Releases',
          type: 'reference',
          schemaId: releaseSchema.id,
          minCount: 0,
          maxCount: -1
        }
      ]
    });
    const first = await createFixtureEntity(db, workspace, releaseSchema.id, {
      data: { eol_date: '2026-01-01' }
    });
    const second = await createFixtureEntity(db, workspace, releaseSchema.id, {
      data: { eol_date: '2027-01-01' }
    });
    const component = await createFixtureEntity(db, workspace, componentSchema.id, {
      data: { technology_releases: [first.id, second.id] }
    });
    const schemas: SchemaCatalog = new Map([
      [releaseSchema.id, releaseSchema],
      [componentSchema.id, componentSchema]
    ]);
    const query: EntityQuery = {
      schemaId: componentSchema.id,
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'equals', value: component.id },
      projections: [
        {
          path: [{ kind: 'forward', fieldId: 'technology_releases' }],
          fieldId: 'eol_date'
        }
      ]
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    expect(matches[0]!.projections['technology_releases.eol_date']).toEqual([
      '2026-01-01',
      '2027-01-01'
    ]);

    const hiddenMatches = await runQuery(db, driver, workspace, schemas, query, {
      visibleEntityIds: [component.id]
    });
    expect(hiddenMatches[0]!.projections['technology_releases.eol_date']).toEqual([]);
  });

  it('fails closed for nested projections when target schemas or fields are unavailable', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const user = await createFixtureUser(db);
    const targetSchema = await createSchema(db, workspace, {
      name: 'Projection target',
      fields: [
        { id: 'visible', name: 'Visible', type: 'text' },
        { id: 'restricted', name: 'Restricted', type: 'text', groupId: 'restricted' }
      ],
      groups: [
        {
          id: 'restricted',
          name: 'Restricted',
          accessControl: { teamIds: ['team-restricted'] }
        }
      ]
    });
    const ownerSchema = await createSchema(db, workspace, {
      name: 'Projection owner',
      fields: [
        {
          id: 'target',
          name: 'Target',
          type: 'reference',
          schemaId: targetSchema.id,
          minCount: 0,
          maxCount: 1
        }
      ]
    });
    const unrelatedSchema = await createSchema(db, workspace, {
      name: 'Projection field collider',
      fields: [
        { id: 'secret', name: 'Secret', type: 'text' },
        { id: 'visible', name: 'Visible', type: 'text' },
        { id: 'restricted', name: 'Restricted', type: 'text' }
      ]
    });

    const target = await createFixtureEntity(db, workspace, targetSchema.id, {
      data: {
        visible: 'visible value',
        secret: 'stale secret',
        restricted: 'restricted value'
      }
    });
    const owner = await createFixtureEntity(db, workspace, ownerSchema.id, {
      data: { target: [target.id] }
    });
    const authCtx = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: 'editor',
      teamAssignments: [],
      schemas: [ownerSchema, targetSchema, unrelatedSchema],
      entities: [owner, target],
      grants: []
    });
    const path = [{ kind: 'forward' as const, fieldId: 'target' }];
    const query: EntityQuery = {
      schemaId: ownerSchema.id,
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'equals', value: owner.id },
      projections: [
        { path, fieldId: 'visible', alias: 'visible' },
        { path, fieldId: 'secret', alias: 'secret' },
        { path, fieldId: 'restricted', alias: 'restricted' }
      ]
    };

    const run = async (schemas: SchemaCatalog) => {
      const validation = validateEntityQueryIR(query, schemas, authCtx);
      expect(validation.ok, JSON.stringify(validation)).toBe(true);
      const compiled = compileEntityQueryIR(query, schemas, driver, workspace, {}, authCtx);
      const rows = await db.catalog.runCompiledEntityQuery(compiled.sql, compiled.params);
      expect(rows).toHaveLength(1);
      return rows[0]!.projections;
    };

    const knownSchemas: SchemaCatalog = new Map([
      [ownerSchema.id, ownerSchema],
      [targetSchema.id, targetSchema],
      [unrelatedSchema.id, unrelatedSchema]
    ]);
    expect(await run(knownSchemas)).toEqual({
      visible: 'visible value',
      secret: null,
      restricted: null
    });

    await db.catalog.deleteSchema(workspace, targetSchema.id);
    const missingTargetSchemas: SchemaCatalog = new Map([
      [ownerSchema.id, ownerSchema],
      [unrelatedSchema.id, unrelatedSchema]
    ]);
    expect(await run(missingTargetSchemas)).toEqual({
      visible: null,
      secret: null,
      restricted: null
    });

    const page = await listEntitiesWithCount(db, workspace, authCtx, {
      entityQuery: query,
      view: 'full'
    });
    expect(page.items[0]?._projections).toEqual({
      visible: null,
      secret: null,
      restricted: null
    });
  });

  it('fails closed for nested projections when the target schema is unavailable as of a date', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const user = await createFixtureUser(db);
    const asOf = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const targetSchemaId = randomUUID();
    const createDatedSchema = async (
      id: string,
      name: string,
      fields: SchemaDbResult['fields'],
      createdAt: Date
    ) =>
      db.catalog.createSchema({
        id,
        workspace,
        name,
        description: '',
        fields,
        templates: [],
        groups: [],
        shared_field_group_links: [],
        color: null,
        icon: null,
        default_owner: null,
        key_prefix: id.slice(0, 8).toUpperCase(),
        created_at: createdAt,
        updated_at: createdAt
      });

    const ownerSchema = await createDatedSchema(
      randomUUID(),
      'Historical projection owner',
      [
        {
          id: 'target',
          name: 'Target',
          type: 'reference',
          schemaId: targetSchemaId,
          minCount: 0,
          maxCount: 1
        }
      ],
      new Date(asOf.getTime() - 2 * 24 * 60 * 60 * 1000)
    );
    const unrelatedSchema = await createDatedSchema(
      randomUUID(),
      'Historical projection field collider',
      [{ id: 'secret', name: 'Secret', type: 'text' }],
      new Date(asOf.getTime() - 2 * 24 * 60 * 60 * 1000)
    );
    const targetSchema = await createDatedSchema(
      targetSchemaId,
      'Future projection target',
      [{ id: 'secret', name: 'Secret', type: 'text' }],
      new Date(asOf.getTime() + 24 * 60 * 60 * 1000)
    );
    const target = await createFixtureEntity(db, workspace, targetSchema.id, {
      data: { secret: 'historical secret' },
      created_at: new Date(asOf.getTime() - 60 * 60 * 1000)
    });
    const owner = await createFixtureEntity(db, workspace, ownerSchema.id, {
      data: { target: [target.id] },
      created_at: new Date(asOf.getTime() - 60 * 60 * 1000)
    });
    const authCtx = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: 'admin',
      teamAssignments: [],
      schemas: [ownerSchema, targetSchema, unrelatedSchema],
      entities: [owner, target],
      grants: []
    });
    const query: EntityQuery = {
      schemaId: ownerSchema.id,
      asOf: asOf.toISOString(),
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'equals', value: owner.id },
      projections: [
        {
          path: [{ kind: 'forward', fieldId: 'target' }],
          fieldId: 'secret',
          alias: 'secret'
        }
      ]
    };

    const page = await listEntitiesWithCount(db, workspace, authCtx, {
      entityQuery: query,
      view: 'full'
    });
    expect(page.total).toBe(1);
    expect(page.items[0]?._projections).toEqual({ secret: null });
  });

  it('rejects projection reuse when independent multi-valued witnesses are ambiguous', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const releaseSchema = await createSchema(db, workspace, {
      name: 'Technology Release',
      fields: [
        { id: 'eol_date', name: 'EOL Date', type: 'date' },
        { id: 'release_cycle', name: 'Release Cycle', type: 'number' }
      ]
    });
    const componentSchema = await createSchema(db, workspace, {
      name: 'Component',
      fields: [
        {
          id: 'technology_releases',
          name: 'Technology Releases',
          type: 'reference',
          schemaId: releaseSchema.id,
          minCount: 0,
          maxCount: -1
        }
      ]
    });
    const schemas: SchemaCatalog = new Map([
      [releaseSchema.id, releaseSchema],
      [componentSchema.id, componentSchema]
    ]);
    const query: EntityQuery = {
      schemaId: componentSchema.id,
      root: {
        kind: 'and',
        children: [
          {
            kind: 'predicate',
            path: [{ kind: 'forward', fieldId: 'technology_releases' }],
            fieldId: 'eol_date',
            op: 'not_empty',
            value: null
          },
          {
            kind: 'predicate',
            path: [{ kind: 'forward', fieldId: 'technology_releases' }],
            fieldId: 'release_cycle',
            op: 'gt',
            value: 1
          }
        ]
      },
      projections: [
        {
          path: [{ kind: 'forward', fieldId: 'technology_releases' }],
          fieldId: 'eol_date'
        }
      ]
    };

    expect(() => compileEntityQueryIR(query, schemas, driver, workspace)).toThrow('ambiguous');
  });

  it('executes EntityQuery through the existing list/count path', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const technologySchema = await createSchema(db, workspace, { name: 'Technology' });
    const releaseSchema = await createSchema(db, workspace, {
      name: 'Technology Release',
      fields: [
        { id: 'eol_date', name: 'EOL Date', type: 'date' },
        {
          id: 'technology',
          name: 'Technology',
          type: 'containment',
          schemaId: technologySchema.id,
          minCount: 1,
          maxCount: 1
        }
      ]
    });
    const componentSchema = await createSchema(db, workspace, {
      name: 'Component',
      fields: [
        {
          id: 'technology_releases',
          name: 'Technology Releases',
          type: 'reference',
          schemaId: releaseSchema.id,
          minCount: 0,
          maxCount: -1
        }
      ]
    });
    const go = await createFixtureEntity(db, workspace, technologySchema.id, {
      slug: 'go'
    });
    const release = await createFixtureEntity(db, workspace, releaseSchema.id, {
      data: { eol_date: '2026-01-01', technology: [go.id] }
    });
    const component = await createFixtureEntity(db, workspace, componentSchema.id, {
      data: { technology_releases: [release.id] }
    });

    const query: EntityQuery = {
      schemaId: componentSchema.id,
      root: {
        kind: 'predicate',
        path: [
          { kind: 'forward', fieldId: 'technology_releases' },
          { kind: 'forward', fieldId: 'technology' }
        ],
        fieldId: '_id',
        op: 'equals',
        value: go.id
      },
      projections: [
        {
          path: [{ kind: 'forward', fieldId: 'technology_releases' }],
          fieldId: 'eol_date',
          alias: 'release_eol'
        }
      ]
    };

    const page = await listEntitiesWithCount(db, workspace, null, {
      entityQuery: query,
      view: 'full',
      limit: 1,
      offset: 0
    });

    expect(page.total).toBe(1);
    expect(page.items.map(item => item._uid)).toEqual([component.id]);
    expect(page.items[0]?._projections).toEqual({ release_eol: ['2026-01-01'] });
    expect(await countEntities(db, workspace, null, { entityQuery: query })).toBe(1);
  });

  it('batch-fetches entities by id via a root _id "in" predicate (#3040-map)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'System' });
    const a = await createFixtureEntity(db, workspace, schema.id, { slug: 'system-a' });
    const b = await createFixtureEntity(db, workspace, schema.id, { slug: 'system-b' });
    await createFixtureEntity(db, workspace, schema.id, { slug: 'system-c' });

    const query: EntityQuery = {
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'in', value: [a.id, b.id] }
    };

    const page = await listEntitiesWithCount(db, workspace, null, {
      entityQuery: query,
      view: 'summary',
      limit: 10,
      offset: 0
    });

    expect(new Set(page.items.map(item => item._uid))).toEqual(new Set([a.id, b.id]));
    expect(page.total).toBe(2);

    // An empty id list matches nothing, rather than every row.
    const empty = await listEntitiesWithCount(db, workspace, null, {
      entityQuery: { root: { kind: 'predicate', path: [], fieldId: '_id', op: 'in', value: [] } },
      view: 'summary',
      limit: 10,
      offset: 0
    });
    expect(empty.total).toBe(0);
  });

  it('matches `in` against multi-valued scalar fields on both SQL drivers', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, {
      name: 'Data Entity',
      fields: [
        {
          id: 'regions',
          name: 'Regions',
          type: 'select',
          enumId: 'regions',
          minCardinality: 0,
          maxCardinality: -1
        }
      ]
    });
    const eu = await createFixtureEntity(db, workspace, schema.id, {
      data: { regions: ['eu', 'us'] }
    });
    await createFixtureEntity(db, workspace, schema.id, {
      data: { regions: ['apac'] }
    });

    const query: EntityQuery = {
      schemaId: schema.id,
      root: { kind: 'predicate', path: [], fieldId: 'regions', op: 'in', value: ['us', 'eu'] }
    };
    const matches = await runQuery(db, driver, workspace, new Map([[schema.id, schema]]), query);

    expect(matches.map(entity => entity.id)).toEqual([eu.id]);
  });

  it('preserves project scope and pagination through the IR list/count path', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const project = await createFixtureProject(db, workspace);
    const otherProject = await createFixtureProject(db, workspace);
    const schema = await createSchema(db, workspace, { name: 'Component' });
    const globalEntity = await createFixtureEntity(db, workspace, schema.id, {
      name: 'A global'
    });
    const projectEntity = await createFixtureEntity(db, workspace, schema.id, {
      project_id: project.id,
      name: 'B project'
    });
    await createFixtureEntity(db, workspace, schema.id, {
      project_id: otherProject.id,
      name: 'C other project'
    });

    const query: EntityQuery = {
      projectId: project.id,
      projectScope: 'project',
      schemaId: schema.id,
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'not_empty', value: null }
    };
    const page = await listEntitiesWithCount(db, workspace, null, {
      entityQuery: query,
      view: 'summary',
      limit: 1,
      offset: 0
    });

    expect(page.total).toBe(1);
    expect(page.items.map(item => item._uid)).toEqual([projectEntity.id]);
    expect(await countEntities(db, workspace, null, { entityQuery: query })).toBe(1);
    expect(page.items.map(item => item._uid)).not.toContain(globalEntity.id);
  });

  it('applies entity visibility before IR traversal results are returned', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'Component' });
    const user = await createFixtureUser(db);
    const allowed = await createFixtureEntity(db, workspace, schema.id);
    const denied = await createFixtureEntity(db, workspace, schema.id);
    const grants = await db.catalog.replaceEntityGrants(workspace, allowed.id, [
      {
        id: randomUUID(),
        workspace,
        entity_id: allowed.id,
        principal_type: 'user',
        principal_id: user.id,
        role: 'editor',
        applies_to: 'self',
        created_at: new Date()
      }
    ]);
    const authCtx = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: null,
      schemas: [schema],
      entities: [allowed, denied],
      grants
    });

    const page = await listEntitiesWithCount(db, workspace, authCtx, {
      entityQuery: {
        schemaId: schema.id,
        root: { kind: 'predicate', path: [], fieldId: '_id', op: 'not_empty', value: null }
      }
    });

    expect(page.items.map(item => item._uid)).toEqual([allowed.id]);
    expect(page.items.map(item => item._uid)).not.toContain(denied.id);
  });

  // #2592: a field id restricted in one schema's field group but also defined, unrestricted, by
  // an unrelated schema used to resolve/compile with no `schema_id` scoping at all, so a caller
  // with no access to the restricted group could still filter/sort/count/project on the field via
  // the unrestricted schema's grant, and the restricted schema's own rows still participated in
  // (or leaked their value into) the result. Reproduces the issue's exact Employee/Contractor
  // scenario end to end (real SQL, both dialects).
  it('scopes compiled SQL to the schemas that granted a field id colliding across schemas', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const user = await createFixtureUser(db);

    const employee = await createSchema(db, workspace, {
      name: 'Employee',
      fields: [{ id: 'salary', name: 'Salary', type: 'number', groupId: 'hr' }],
      groups: [{ id: 'hr', name: 'HR', accessControl: { teamIds: ['team-hr'] } }]
    });
    const contractor = await createSchema(db, workspace, {
      name: 'Contractor',
      fields: [{ id: 'salary', name: 'Salary', type: 'number' }]
    });

    const employeeEntity = await createFixtureEntity(db, workspace, employee.id, {
      name: 'Restricted Employee',
      data: { salary: 500 }
    });
    const contractorEntity = await createFixtureEntity(db, workspace, contractor.id, {
      name: 'Visible Contractor',
      data: { salary: 200 }
    });

    const schemas: SchemaCatalog = new Map([
      [employee.id, employee],
      [contractor.id, contractor]
    ]);

    const noAccess = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: null,
      schemas: [employee, contractor],
      entities: [employeeEntity, contractorEntity],
      grants: []
    });
    const hrAccess = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: null,
      teamAssignments: [{ teamId: 'team-hr', role: 'team_reviewer' }],
      schemas: [employee, contractor],
      entities: [employeeEntity, contractorEntity],
      grants: []
    });

    const filterQuery: EntityQuery = {
      root: { kind: 'predicate', path: [], fieldId: 'salary', op: 'gt', value: 100 }
    };

    const runFiltered = async (authCtx: ReturnType<typeof buildAuthorizationContext> | null) => {
      const validation = validateEntityQueryIR(filterQuery, schemas, authCtx);
      expect(validation.ok, JSON.stringify(validation)).toBe(true);
      const { sql, params } = compileEntityQueryIR(
        filterQuery,
        schemas,
        driver,
        workspace,
        {},
        authCtx
      );
      return db.catalog.runCompiledEntityQuery(sql, params);
    };

    const noAccessMatches = await runFiltered(noAccess);
    expect(noAccessMatches.map(entity => entity.id)).toEqual([contractorEntity.id]);
    expect(noAccessMatches.map(entity => entity.id)).not.toContain(employeeEntity.id);

    const hrAccessMatches = await runFiltered(hrAccess);
    expect(hrAccessMatches.map(entity => entity.id)).toEqual(
      expect.arrayContaining([employeeEntity.id, contractorEntity.id])
    );

    const projectionQuery: EntityQuery = {
      root: { kind: 'and', children: [] },
      projections: [{ path: [], fieldId: 'salary' }]
    };
    const projValidation = validateEntityQueryIR(projectionQuery, schemas, noAccess);
    expect(projValidation.ok, JSON.stringify(projValidation)).toBe(true);
    const { sql: projSql, params: projParams } = compileEntityQueryIR(
      projectionQuery,
      schemas,
      driver,
      workspace,
      {},
      noAccess
    );
    const projRows = await db.catalog.runCompiledEntityQuery(projSql, projParams);
    const employeeRow = projRows.find(row => row.id === employeeEntity.id);
    const contractorRow = projRows.find(row => row.id === contractorEntity.id);
    expect(employeeRow?.projections['salary']).toBeNull();
    expect(contractorRow?.projections['salary']).toBe(200);
  });

  it('preserves restricted-field unknown semantics through negation and composition', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const user = await createFixtureUser(db);

    const employee = await createSchema(db, workspace, {
      name: 'Employee',
      fields: [{ id: 'salary', name: 'Salary', type: 'number', groupId: 'hr' }],
      groups: [{ id: 'hr', name: 'HR', accessControl: { teamIds: ['team-hr'] } }]
    });
    const contractor = await createSchema(db, workspace, {
      name: 'Contractor',
      fields: [{ id: 'salary', name: 'Salary', type: 'number' }]
    });

    const restrictedEmployee = await createFixtureEntity(db, workspace, employee.id, {
      name: 'Restricted Employee',
      data: { salary: 500 }
    });
    const highContractor = await createFixtureEntity(db, workspace, contractor.id, {
      name: 'High Contractor',
      data: { salary: 200 }
    });
    const lowContractor = await createFixtureEntity(db, workspace, contractor.id, {
      name: 'Low Contractor',
      data: { salary: 50 }
    });

    const schemas: SchemaCatalog = new Map([
      [employee.id, employee],
      [contractor.id, contractor]
    ]);
    const noAccess = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: 'editor',
      schemas: [employee, contractor],
      entities: [restrictedEmployee, highContractor, lowContractor],
      grants: []
    });
    const hrAccess = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: 'editor',
      teamAssignments: [{ teamId: 'team-hr', role: 'team_reviewer' }],
      schemas: [employee, contractor],
      entities: [restrictedEmployee, highContractor, lowContractor],
      grants: []
    });

    const predicate = (fieldId: string, op: 'equals' | 'gt', value: unknown) => ({
      kind: 'predicate' as const,
      path: [],
      fieldId,
      op,
      value
    });
    const queryFor = (root: EntityQuery['root'], projections?: EntityQuery['projections']) => ({
      root,
      ...(projections ? { projections } : {})
    });
    const run = async (
      query: EntityQuery,
      authCtx: ReturnType<typeof buildAuthorizationContext>
    ) => {
      const validation = validateEntityQueryIR(query, schemas, authCtx);
      expect(validation.ok, JSON.stringify(validation)).toBe(true);
      const compiled = compileEntityQueryIR(query, schemas, driver, workspace, {}, authCtx);
      return db.catalog.runCompiledEntityQuery(compiled.sql, compiled.params);
    };

    const positive = queryFor(predicate('salary', 'gt', 100));
    expect((await run(positive, noAccess)).map(entity => entity.id)).toEqual([highContractor.id]);
    expect((await run(positive, hrAccess)).map(entity => entity.id)).toEqual(
      expect.arrayContaining([restrictedEmployee.id, highContractor.id])
    );

    const negated = queryFor({ kind: 'not', child: predicate('salary', 'gt', 100) });
    expect((await run(negated, noAccess)).map(entity => entity.id)).toEqual([lowContractor.id]);

    const conjunction = queryFor({
      kind: 'and',
      children: [predicate('salary', 'gt', 100), predicate('_name', 'equals', 'High Contractor')]
    });
    expect((await run(conjunction, noAccess)).map(entity => entity.id)).toEqual([
      highContractor.id
    ]);

    const disjunction = queryFor({
      kind: 'or',
      children: [predicate('salary', 'gt', 100), predicate('_name', 'equals', 'No such entity')]
    });
    expect((await run(disjunction, noAccess)).map(entity => entity.id)).toEqual([
      highContractor.id
    ]);

    const disjunctionWithKnownMatch = queryFor({
      kind: 'or',
      children: [
        predicate('salary', 'gt', 100),
        predicate('_name', 'equals', 'Restricted Employee')
      ]
    });
    expect((await run(disjunctionWithKnownMatch, noAccess)).map(entity => entity.id)).toEqual(
      expect.arrayContaining([restrictedEmployee.id, highContractor.id])
    );

    const negatedPage = await listEntitiesWithCount(db, workspace, noAccess, {
      entityQuery: negated,
      view: 'full'
    });
    expect(negatedPage.total).toBe(1);
    expect(negatedPage.items.map(entity => entity._uid)).toEqual([lowContractor.id]);
    expect(await countEntities(db, workspace, noAccess, { entityQuery: negated })).toBe(1);

    const projectionQuery = queryFor({ kind: 'and', children: [] }, [
      { path: [], fieldId: 'salary' }
    ]);
    const projected = await run(projectionQuery, noAccess);
    expect(
      projected.find(entity => entity.id === restrictedEmployee.id)?.projections['salary']
    ).toBe(null);
    expect(projected.find(entity => entity.id === highContractor.id)?.projections['salary']).toBe(
      200
    );
    expect(projected.find(entity => entity.id === lowContractor.id)?.projections['salary']).toBe(
      50
    );
  });

  it('preserves restricted relation-field unknown semantics through negation, counts, and projections', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const user = await createFixtureUser(db);
    const endpointSchema = await createSchema(db, workspace, { name: 'Endpoint' });
    const restrictedRelation = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Restricted Relation',
      description: '',
      in_schema_ids: [endpointSchema.id],
      out_schema_ids: [endpointSchema.id],
      fields: [{ id: 'note', name: 'Note', type: 'text', groupId: 'restricted' }],
      groups: [
        { id: 'restricted', name: 'Restricted', accessControl: { teamIds: ['team-restricted'] } }
      ],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });
    const unrestrictedRelation = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Unrestricted Relation',
      description: '',
      in_schema_ids: [endpointSchema.id],
      out_schema_ids: [endpointSchema.id],
      fields: [{ id: 'note', name: 'Note', type: 'text' }],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });
    const left = await createFixtureEntity(db, workspace, endpointSchema.id, {
      name: 'Left'
    });
    const right = await createFixtureEntity(db, workspace, endpointSchema.id, {
      name: 'Right'
    });
    const restricted = await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: restrictedRelation.id,
      in_entity_id: left.id,
      out_entity_id: right.id,
      data: { note: 'secret' },
      created_at: new Date(),
      updated_at: new Date()
    });
    const visible = await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: unrestrictedRelation.id,
      in_entity_id: left.id,
      out_entity_id: right.id,
      data: { note: 'visible' },
      created_at: new Date(),
      updated_at: new Date()
    });
    const low = await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: unrestrictedRelation.id,
      in_entity_id: right.id,
      out_entity_id: left.id,
      data: { note: 'low' },
      created_at: new Date(),
      updated_at: new Date()
    });

    const schemas: SchemaCatalog = new Map([[endpointSchema.id, endpointSchema]]);
    const relationSchemas = new Map([
      [restrictedRelation.id, restrictedRelation],
      [unrestrictedRelation.id, unrestrictedRelation]
    ]);
    const noAccess = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: 'editor',
      schemas: [endpointSchema],
      entities: [left, right],
      grants: []
    });
    const queryFor = (root: EntityQuery['root'], projections?: EntityQuery['projections']) => ({
      root_kind: 'relation' as const,
      root,
      ...(projections ? { projections } : {})
    });
    const run = async (query: EntityQuery) => {
      const validation = validateEntityQueryIR(query, schemas, noAccess, relationSchemas);
      expect(validation.ok, JSON.stringify(validation)).toBe(true);
      const compiled = compileEntityQueryIR(
        query,
        schemas,
        driver,
        workspace,
        {},
        noAccess,
        relationSchemas
      );
      return db.relation.runCompiledRelationQuery(compiled.sql, compiled.params);
    };
    const predicate = {
      kind: 'predicate' as const,
      path: [],
      fieldId: 'note',
      op: 'equals' as const,
      value: 'visible'
    };

    expect((await run(queryFor(predicate))).map(relation => relation.id)).toEqual([visible.id]);
    expect(
      (await run(queryFor({ kind: 'not', child: predicate }))).map(relation => relation.id)
    ).toEqual([low.id]);

    const negated = queryFor({ kind: 'not', child: predicate });
    const countQuery = compileEntityQueryCountIR(
      negated,
      schemas,
      driver,
      workspace,
      {},
      noAccess,
      relationSchemas
    );
    const count = await db.relation.runCompiledRelationCountQuery(
      countQuery.sql,
      countQuery.params
    );
    expect(count).toBe(1);

    const projectionQuery = queryFor({ kind: 'and', children: [] }, [
      { path: [], fieldId: 'note' }
    ]);
    const projected = await run(projectionQuery);
    expect(
      projected.find(relation => relation.id === restricted.id)?.projections['note']
    ).toBeNull();
    expect(projected.find(relation => relation.id === visible.id)?.projections['note']).toBe(
      'visible'
    );
  });

  it('scopes typed-relation hops and projection bindings to accessible owner schemas', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const user = await createFixtureUser(db);
    const relationSchemaId = randomUUID();

    const targetSchema = await createSchema(db, workspace, { name: 'Target' });
    const openOwnerSchema = await createSchema(db, workspace, {
      name: 'Open Owner',
      fields: [
        {
          id: 'depends_on',
          name: 'Depends on',
          type: 'typedRelation',
          relationSchemaId,
          direction: 'out',
          minCount: 0,
          maxCount: -1
        }
      ]
    });
    const lockedOwnerSchema = await createSchema(db, workspace, {
      name: 'Locked Owner',
      fields: [
        {
          id: 'depends_on',
          name: 'Depends on',
          type: 'typedRelation',
          relationSchemaId,
          direction: 'out',
          minCount: 0,
          maxCount: -1,
          groupId: 'locked'
        }
      ],
      groups: [{ id: 'locked', name: 'Locked', accessControl: { teamIds: ['team-locked'] } }]
    });
    const relationSchema: RelationSchemaDbResult = await db.relation.createRelationSchema({
      id: relationSchemaId,
      workspace,
      name: 'Depends On',
      description: '',
      in_schema_ids: [targetSchema.id],
      out_schema_ids: [openOwnerSchema.id, lockedOwnerSchema.id],
      fields: [
        { id: 'note', name: 'Note', type: 'text', requirementLevel: 'optional' },
        { id: 'status', name: 'Status', type: 'text', requirementLevel: 'optional' }
      ],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });

    const target = await createFixtureEntity(db, workspace, targetSchema.id, {
      name: 'Target Entity'
    });
    const openOwner = await createFixtureEntity(db, workspace, openOwnerSchema.id, {
      name: 'Open Owner'
    });
    const lockedOwner = await createFixtureEntity(db, workspace, lockedOwnerSchema.id, {
      name: 'Locked Owner'
    });
    const relationData = { note: 'visible relation note', status: 'active' };
    await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: relationSchema.id,
      in_entity_id: target.id,
      out_entity_id: openOwner.id,
      data: relationData,
      created_at: new Date(),
      updated_at: new Date()
    });
    await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: relationSchema.id,
      in_entity_id: target.id,
      out_entity_id: lockedOwner.id,
      data: relationData,
      created_at: new Date(),
      updated_at: new Date()
    });

    const schemas: SchemaCatalog = new Map([
      [targetSchema.id, targetSchema],
      [openOwnerSchema.id, openOwnerSchema],
      [lockedOwnerSchema.id, lockedOwnerSchema]
    ]);
    const relationSchemas = new Map([[relationSchema.id, relationSchema]]);
    const noAccess = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: null,
      schemas: [targetSchema, openOwnerSchema, lockedOwnerSchema],
      entities: [target, openOwner, lockedOwner],
      grants: []
    });
    const privileged = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: 'admin',
      schemas: [targetSchema, openOwnerSchema, lockedOwnerSchema],
      entities: [target, openOwner, lockedOwner],
      grants: []
    });

    const path = (ownerSchemaIds: string[]) => [
      {
        kind: 'typedRelation' as const,
        fieldId: 'depends_on',
        relationSchemaId: relationSchema.id,
        direction: 'out' as const,
        ownerSchemaIds
      }
    ];
    const query: EntityQuery = {
      root: { kind: 'relationExists', path: path([openOwnerSchema.id]) },
      projections: [
        { path: path([openOwnerSchema.id]), fieldId: '_name', alias: 'target_name' },
        {
          path: path([openOwnerSchema.id]),
          fieldId: 'note',
          source: 'relation',
          alias: 'relation_note'
        },
        {
          path: path([openOwnerSchema.id]),
          fieldId: 'status',
          source: 'relation',
          alias: 'relation_status'
        }
      ]
    };

    const compileAndRun = async (
      authCtx: ReturnType<typeof buildAuthorizationContext>,
      ownerSchemaIds: string[]
    ) => {
      const scopedQuery: EntityQuery = {
        ...query,
        root: { kind: 'relationExists', path: path(ownerSchemaIds) },
        projections: query.projections!.map(projection => ({
          ...projection,
          path: path(ownerSchemaIds)
        }))
      };
      const validation = validateEntityQueryIR(scopedQuery, schemas, authCtx, relationSchemas);
      expect(validation.ok, JSON.stringify(validation)).toBe(true);
      const compiled = compileEntityQueryIR(
        scopedQuery,
        schemas,
        driver,
        workspace,
        {},
        authCtx,
        relationSchemas
      );
      expect(compiled.sql).toContain('LEFT JOIN scoped_entity in_relation_source_endpoint');
      expect(compiled.sql).toMatch(
        /r\.schema_id = (?:\$\d+|\?) AND out_relation_source_endpoint\.schema_id IN \((?:\$\d+|\?)(?:, (?:\$\d+|\?))*\)/
      );
      return db.catalog.runCompiledEntityQuery(compiled.sql, compiled.params);
    };

    const noAccessMatches = await compileAndRun(noAccess, [openOwnerSchema.id]);
    expect(noAccessMatches.map(entity => entity.id)).toEqual([openOwner.id]);
    expect(noAccessMatches[0]?.projections['target_name']).toEqual(['Target Entity']);
    expect(noAccessMatches[0]?.projections['relation_note']).toEqual([relationData.note]);
    expect(noAccessMatches[0]?.projections['relation_status']).toEqual([relationData.status]);

    const privilegedMatches = await compileAndRun(privileged, [
      openOwnerSchema.id,
      lockedOwnerSchema.id
    ]);
    expect(privilegedMatches.map(entity => entity.id)).toEqual(
      expect.arrayContaining([openOwner.id, lockedOwner.id])
    );

    const restrictedBinding: EntityQuery = {
      root: { kind: 'relationExists', path: path([openOwnerSchema.id, lockedOwnerSchema.id]) }
    };
    const restrictedValidation = validateEntityQueryIR(
      restrictedBinding,
      schemas,
      noAccess,
      relationSchemas
    );
    expect(restrictedValidation.ok).toBe(false);
  });

  it('does not let a relation instance version leak into an asOf entity query (#2687)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'Service' });
    const relationSchema = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Depends On',
      description: '',
      in_schema_ids: [schema.id],
      out_schema_ids: [schema.id],
      fields: [],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });
    const entityA = await createFixtureEntity(db, workspace, schema.id, { name: 'A' });
    const entityB = await createFixtureEntity(db, workspace, schema.id, { name: 'B' });
    const relation = await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: relationSchema.id,
      in_entity_id: entityA.id,
      out_entity_id: entityB.id,
      data: {},
      created_at: new Date(),
      updated_at: new Date()
    });
    // Simulates what relationOperations.ts now writes on relation create — a record_version row
    // sharing the same table entities' asOf reconstruction reads from.
    await db.catalog.createEntityVersion({
      id: randomUUID(),
      workspace,
      record_id: relation.id,
      version_number: 1,
      kind: 'autosave',
      commit_message: null,
      created_at: new Date(),
      created_by: null,
      state: {
        id: relation.id,
        workspace,
        schema_id: relationSchema.id,
        in_entity_id: entityA.id,
        out_entity_id: entityB.id,
        data: {},
        version: 1,
        approval_policy_override: null,
        created_at: relation.created_at.toISOString(),
        updated_at: relation.updated_at.toISOString()
      },
      applied_case_revision_id: null
    });

    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const query: EntityQuery = {
      asOf: new Date().toISOString(),
      schemaId: schema.id,
      root: { kind: 'predicate', path: [], fieldId: '_id', op: 'not_empty', value: null }
    };

    const matches = await runQuery(db, driver, workspace, schemas, query);
    const ids = matches.map(result => result.id);
    expect(ids.sort()).toEqual([entityA.id, entityB.id].sort());
    expect(ids).not.toContain(relation.id);
  });

  it('reconstructs a typed relation hop and its field data as of a point in time (#2687)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const relationSchemaId = randomUUID();
    const ownerSchema = await createSchema(db, workspace, {
      name: 'Owner',
      fields: [
        {
          id: 'depends_on',
          name: 'Depends on',
          type: 'typedRelation',
          relationSchemaId,
          direction: 'out',
          minCount: 0,
          maxCount: -1
        }
      ]
    });
    const relationSchema = await db.relation.createRelationSchema({
      id: relationSchemaId,
      workspace,
      name: 'Depends On',
      description: '',
      in_schema_ids: [ownerSchema.id],
      out_schema_ids: [ownerSchema.id],
      fields: [{ id: 'status', name: 'Status', type: 'text', requirementLevel: 'optional' }],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });

    const owner = await createFixtureEntity(db, workspace, ownerSchema.id, {
      name: 'Owner Entity'
    });
    const target = await createFixtureEntity(db, workspace, ownerSchema.id, {
      name: 'Target Entity'
    });
    // Must postdate both entities' own created_at (set to "now" by the fixture helper above), or
    // an asOf point between them would find neither entity to have existed yet.
    const afterEntities = Date.now();
    const historicalDate = new Date(afterEntities + 1000);
    const liveDate = new Date(afterEntities + 3000);
    const relation = await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: relationSchema.id,
      in_entity_id: target.id,
      out_entity_id: owner.id,
      data: { status: 'final' },
      version: 2,
      created_at: historicalDate,
      updated_at: liveDate
    });
    await db.catalog.createEntityVersion({
      id: randomUUID(),
      workspace,
      record_id: relation.id,
      version_number: 1,
      kind: 'autosave',
      commit_message: null,
      created_at: historicalDate,
      created_by: null,
      state: {
        id: relation.id,
        workspace,
        schema_id: relationSchema.id,
        in_entity_id: target.id,
        out_entity_id: owner.id,
        data: { status: 'draft' },
        version: 1,
        approval_policy_override: null,
        created_at: historicalDate.toISOString(),
        updated_at: historicalDate.toISOString()
      },
      applied_case_revision_id: null
    });

    const schemas: SchemaCatalog = new Map([[ownerSchema.id, ownerSchema]]);
    const relationSchemas = new Map([[relationSchema.id, relationSchema]]);
    const path = (value: string) => [
      {
        kind: 'typedRelation' as const,
        fieldId: 'depends_on',
        relationSchemaId: relationSchema.id,
        direction: 'out' as const,
        ownerSchemaIds: [ownerSchema.id],
        filter: {
          kind: 'predicate' as const,
          path: [],
          fieldId: 'status',
          op: 'equals' as const,
          value
        }
      }
    ];
    const runFor = async (asOf: string | undefined, statusValue: string) => {
      const query: EntityQuery = {
        asOf,
        root: { kind: 'relationExists', path: path(statusValue) }
      };
      const validation = validateEntityQueryIR(query, schemas, null, relationSchemas);
      expect(validation.ok, JSON.stringify(validation)).toBe(true);
      const compiled = compileEntityQueryIR(
        query,
        schemas,
        driver,
        workspace,
        {},
        null,
        relationSchemas
      );
      const rows = await db.catalog.runCompiledEntityQuery(compiled.sql, compiled.params);
      return rows.map(row => row.id);
    };

    // Live state has status 'final' — matches 'final', not 'draft'.
    expect(await runFor(undefined, 'final')).toEqual([owner.id]);
    expect(await runFor(undefined, 'draft')).toEqual([]);

    // asOf the historical point, the relation had status 'draft', not the live 'final'.
    const asOfHistorical = new Date(historicalDate.getTime() + 1000).toISOString();
    expect(await runFor(asOfHistorical, 'draft')).toEqual([owner.id]);
    expect(await runFor(asOfHistorical, 'final')).toEqual([]);
  });

  it('applies only field data from active future changes to relation-rooted asOf queries (#2702, #4145)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const project = await createFixtureProject(db, workspace);
    const user = await createFixtureUser(db);
    const schema = await createSchema(db, workspace, { name: 'System' });
    const relationSchema = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Depends On',
      description: '',
      in_schema_ids: [schema.id],
      out_schema_ids: [schema.id],
      fields: [{ id: 'status', name: 'Status', type: 'text' }],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });
    const entityA = await createFixtureEntity(db, workspace, schema.id, { name: 'A' });
    const entityB = await createFixtureEntity(db, workspace, schema.id, { name: 'B' });
    const relation = await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: relationSchema.id,
      in_entity_id: entityA.id,
      out_entity_id: entityB.id,
      data: { status: 'current', removed: 'old value' },
      created_at: new Date('2026-01-01T00:00:00.000Z'),
      updated_at: new Date('2026-01-01T00:00:00.000Z')
    });
    await db.catalog.createEntityVersion({
      id: randomUUID(),
      workspace,
      record_id: relation.id,
      version_number: 1,
      kind: 'autosave',
      commit_message: null,
      created_at: new Date('2026-01-01T00:00:00.000Z'),
      created_by: null,
      state: {
        id: relation.id,
        workspace,
        schema_id: relationSchema.id,
        in_entity_id: entityA.id,
        out_entity_id: entityB.id,
        data: { status: 'current', removed: 'old value' },
        version: 1,
        approval_policy_override: null,
        created_at: relation.created_at.toISOString(),
        updated_at: relation.updated_at.toISOString()
      },
      applied_case_revision_id: null
    });
    const legacy = await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: relationSchema.id,
      in_entity_id: entityB.id,
      out_entity_id: entityA.id,
      data: { status: 'current', removed: 'old value' },
      created_at: relation.created_at,
      updated_at: relation.updated_at
    });
    const createCase = (effectiveDate: string, proposedState: Record<string, unknown>) =>
      db.changeCase.createCase({
        id: randomUUID(),
        workspace,
        project_id: project.id,
        name: 'planned relation status change',
        description: null,
        effective_date: effectiveDate,
        milestone_id: null,
        message: 'planned relation status change',
        created_by: user.id,
        created_at: new Date('2026-01-02T00:00:00.000Z'),
        members: [relation, legacy].map(row => ({
          entity_id: row.id,
          base_version: row.version,
          base_state: { data: row.data },
          proposed_state: proposedState,
          diff: {}
        }))
      });
    await createCase('2030-01-01', {
      schema_id: randomUUID(),
      in_entity_id: randomUUID(),
      out_entity_id: randomUUID(),
      owner: randomUUID(),
      version: 99,
      data: { status: 'proposed' }
    });
    await createCase('2030-01-02', { data: ['invalid'], schema_id: randomUUID() });

    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const relationSchemas = new Map([[relationSchema.id, relationSchema]]);
    const runFor = async (asOf: string | undefined) => {
      const query: EntityQuery = {
        asOf,
        projectId: project.id,
        projectScope: 'project',
        schemaId: relationSchema.id,
        root: { kind: 'predicate', path: [], fieldId: 'status', op: 'equals', value: 'proposed' }
      };
      const validation = validateEntityQueryIR(query, schemas, null, relationSchemas);
      expect(validation.ok, JSON.stringify(validation)).toBe(true);
      const compiled = compileEntityQueryIR(
        query,
        schemas,
        driver,
        workspace,
        {},
        null,
        relationSchemas
      );
      const rows = await db.relation.runCompiledRelationQuery(compiled.sql, compiled.params);
      return rows;
    };

    // Live state has status 'current' — the proposed change hasn't been applied yet.
    expect(await runFor(undefined)).toEqual([]);

    // asOf before the case's effective_date: proposed change not yet in effect.
    expect(await runFor('2026-06-01T00:00:00.000Z')).toEqual([]);

    // asOf past the effective_date: the planned change is folded into the reconstructed state,
    // matching how the entity-rooted path already applies active_future_events (#2702).
    const expected = [relation, legacy]
      .map(row => ({
        id: row.id,
        schema_id: relationSchema.id,
        in_entity_id: row.in_entity_id,
        out_entity_id: row.out_entity_id,
        owner: null,
        version: 1,
        data: { status: 'proposed' }
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const sql = await runFor('2030-02-01T00:00:00.000Z');
    expect(sql.sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      expected.map(row => expect.objectContaining(row))
    );
    const reconstructed = await reconstructRelationsAsOf(
      db,
      workspace,
      new Date('2030-02-01'),
      null,
      [relation.id, legacy.id]
    );
    expect(reconstructed.sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      expected.map(row => expect.objectContaining(row))
    );
    expect(
      await reconstructRelationsAsOf(
        db,
        workspace,
        new Date('2030-02-01'),
        null,
        [legacy.id],
        false
      )
    ).toMatchObject([{ id: legacy.id, data: { status: 'current', removed: 'old value' } }]);
  });

  it('reconstructs only legacy relations that existed at the requested date and have no history', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const createdAt = new Date('2026-01-01');
    const asOf = new Date('2026-02-01');
    const later = new Date('2026-03-01');
    const schema = await createSchema(db, workspace, { name: 'System' });
    const relationSchema = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Depends on',
      description: '',
      in_schema_ids: [schema.id],
      out_schema_ids: [schema.id],
      fields: [{ id: 'status', name: 'Status', type: 'text' }],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: createdAt,
      updated_at: createdAt
    });
    const source = await createFixtureEntity(db, workspace, schema.id, { created_at: createdAt });
    const createRelation = async (date: Date, status: string) => {
      const target = await createFixtureEntity(db, workspace, schema.id, { created_at: createdAt });
      return db.relation.createRelation({
        id: randomUUID(),
        workspace,
        schema_id: relationSchema.id,
        in_entity_id: source.id,
        out_entity_id: target.id,
        data: { status },
        created_at: date,
        updated_at: date
      });
    };
    const legacy = await createRelation(createdAt, 'legacy');
    const future = await createRelation(later, 'future');
    const laterHistory = await createRelation(createdAt, 'later history');
    const deleted = await createRelation(createdAt, 'deleted');
    const deletedWithHistory = await createRelation(createdAt, 'deleted with history');
    await db.relation.deleteRelation(workspace, deleted.id);
    await db.relation.deleteRelation(workspace, deletedWithHistory.id);

    for (const [relation, date, kind] of [
      [laterHistory, later, 'autosave'],
      [deletedWithHistory, createdAt, 'deleted']
    ] as const) {
      await db.catalog.createEntityVersion({
        id: randomUUID(),
        workspace,
        record_id: relation.id,
        version_number: relation.version,
        kind,
        commit_message: null,
        created_at: date,
        created_by: null,
        state: relationToBaseState(relation),
        applied_case_revision_id: null
      });
    }
    const query: EntityQuery = {
      root_kind: 'relation',
      asOf: asOf.toISOString(),
      schemaId: relationSchema.id,
      root: { kind: 'predicate', path: [], fieldId: 'status', op: 'not_empty', value: null }
    };
    const compiled = compileEntityQueryIR(
      query,
      new Map([[schema.id, schema]]),
      driver,
      workspace,
      {},
      null,
      new Map([[relationSchema.id, relationSchema]])
    );
    const sql = await db.relation.runCompiledRelationQuery(compiled.sql, compiled.params);
    const reconstructed = await reconstructRelationsAsOf(db, workspace, asOf, null);
    expect(sql.map(row => row.id)).toEqual([legacy.id]);
    expect(reconstructed.map(row => row.id)).toEqual([legacy.id]);
    expect(reconstructed[0]!.data).toEqual({ status: 'legacy' });
    expect(
      await reconstructRelationsAsOf(db, workspace, asOf, null, [
        legacy.id,
        future.id,
        laterHistory.id,
        deleted.id,
        deletedWithHistory.id
      ])
    ).toMatchObject([{ id: legacy.id }]);
    expect(await reconstructRelationsAsOf(db, workspace, asOf, null, [])).toEqual([]);
    expect(
      (await reconstructRelationsAsOf(db, workspace, later, null, [laterHistory.id])).map(
        row => row.id
      )
    ).toEqual([laterHistory.id]);
  });

  it('narrows relation-rooted temporal candidates without changing results (#2725)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'System' });
    const otherSchema = await createSchema(db, workspace, { name: 'Other System' });
    const relationSchema = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Depends On',
      description: '',
      in_schema_ids: [schema.id],
      out_schema_ids: [schema.id],
      fields: [{ id: 'status', name: 'Status', type: 'text' }],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });
    const otherRelationSchema = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Other Relation',
      description: '',
      in_schema_ids: [otherSchema.id],
      out_schema_ids: [otherSchema.id],
      fields: [{ id: 'status', name: 'Status', type: 'text' }],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });
    const inEntity = await createFixtureEntity(db, workspace, schema.id, { name: 'In' });
    const outEntity = await createFixtureEntity(db, workspace, schema.id, { name: 'Out' });
    const otherInEntity = await createFixtureEntity(db, workspace, otherSchema.id, {
      name: 'Other In'
    });
    const otherOutEntity = await createFixtureEntity(db, workspace, otherSchema.id, {
      name: 'Other Out'
    });
    const historicalDate = new Date('2026-01-01T00:00:00.000Z');
    const asOf = new Date('2026-01-02T00:00:00.000Z');

    const createHistoricalRelation = async (
      relationSchemaId: string,
      inEntityId: string,
      outEntityId: string,
      status: string
    ) => {
      const relation = await db.relation.createRelation({
        id: randomUUID(),
        workspace,
        schema_id: relationSchemaId,
        in_entity_id: inEntityId,
        out_entity_id: outEntityId,
        data: { status },
        created_at: historicalDate,
        updated_at: historicalDate
      });
      await db.catalog.createEntityVersion({
        id: randomUUID(),
        workspace,
        record_id: relation.id,
        version_number: 1,
        kind: 'autosave',
        commit_message: null,
        created_at: historicalDate,
        created_by: null,
        state: {
          id: relation.id,
          workspace,
          schema_id: relationSchemaId,
          in_entity_id: inEntityId,
          out_entity_id: outEntityId,
          data: { status },
          version: 1,
          approval_policy_override: null,
          created_at: historicalDate.toISOString(),
          updated_at: historicalDate.toISOString()
        },
        applied_case_revision_id: null
      });
      return relation;
    };

    const selected = await createHistoricalRelation(
      relationSchema.id,
      inEntity.id,
      outEntity.id,
      'historical'
    );
    await createHistoricalRelation(
      otherRelationSchema.id,
      otherInEntity.id,
      otherOutEntity.id,
      'historical'
    );

    const schemas: SchemaCatalog = new Map([
      [schema.id, schema],
      [otherSchema.id, otherSchema]
    ]);
    const relationSchemas = new Map([
      [relationSchema.id, relationSchema],
      [otherRelationSchema.id, otherRelationSchema]
    ]);
    const query: EntityQuery = {
      root_kind: 'relation',
      asOf: asOf.toISOString(),
      root: {
        kind: 'and',
        children: [
          {
            kind: 'predicate',
            path: [],
            fieldId: '_schemaId',
            op: 'equals',
            value: relationSchema.id
          },
          {
            kind: 'predicate',
            path: [],
            fieldId: '_inEntityId',
            op: 'equals',
            value: inEntity.id
          },
          { kind: 'predicate', path: [], fieldId: 'status', op: 'equals', value: 'historical' }
        ]
      }
    };

    const validation = validateEntityQueryIR(query, schemas, null, relationSchemas);
    expect(validation.ok, JSON.stringify(validation)).toBe(true);
    const compiled = compileEntityQueryIR(
      query,
      schemas,
      driver,
      workspace,
      {},
      null,
      relationSchemas
    );
    const rows = await db.relation.runCompiledRelationQuery(compiled.sql, compiled.params);

    expect(rows.map(row => row.id)).toEqual([selected.id]);
  });

  it('executes a relation-rooted query end to end (#2689)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'System' });
    const relationSchema = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Depends On',
      description: '',
      in_schema_ids: [schema.id],
      out_schema_ids: [schema.id],
      fields: [{ id: 'status', name: 'Status', type: 'text' }],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });
    const entityA = await createFixtureEntity(db, workspace, schema.id, { name: 'A' });
    const entityB = await createFixtureEntity(db, workspace, schema.id, { name: 'B' });
    const entityC = await createFixtureEntity(db, workspace, schema.id, { name: 'C' });
    const matching = await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: relationSchema.id,
      in_entity_id: entityA.id,
      out_entity_id: entityB.id,
      data: { status: 'active' },
      created_at: new Date(),
      updated_at: new Date()
    });
    await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: relationSchema.id,
      in_entity_id: entityA.id,
      out_entity_id: entityC.id,
      data: { status: 'inactive' },
      created_at: new Date(),
      updated_at: new Date()
    });

    const schemas: SchemaCatalog = new Map([[schema.id, schema]]);
    const relationSchemas = new Map([[relationSchema.id, relationSchema]]);

    // Scalar predicate directly on the relation row.
    const scalarQuery: EntityQuery = {
      schemaId: relationSchema.id,
      root: { kind: 'predicate', path: [], fieldId: 'status', op: 'equals', value: 'active' }
    };
    const scalarValidation = validateEntityQueryIR(scalarQuery, schemas, null, relationSchemas);
    expect(scalarValidation.ok, JSON.stringify(scalarValidation)).toBe(true);
    const scalarCompiled = compileEntityQueryIR(
      scalarQuery,
      schemas,
      driver,
      workspace,
      {},
      null,
      relationSchemas
    );
    const scalarRows = await db.relation.runCompiledRelationQuery(
      scalarCompiled.sql,
      scalarCompiled.params
    );
    expect(scalarRows.map(row => row.id)).toEqual([matching.id]);
    expect(scalarRows[0]!.in_entity_name).toBe('A');
    expect(scalarRows[0]!.out_entity_name).toBe('B');

    // endpoint traversal: relations whose 'out' endpoint is named 'C'.
    const endpointQuery: EntityQuery = {
      schemaId: relationSchema.id,
      root: {
        kind: 'predicate',
        path: [{ kind: 'endpoint', direction: 'out' }],
        fieldId: '_name',
        op: 'equals',
        value: 'C'
      }
    };
    const endpointValidation = validateEntityQueryIR(endpointQuery, schemas, null, relationSchemas);
    expect(endpointValidation.ok, JSON.stringify(endpointValidation)).toBe(true);
    const endpointCompiled = compileEntityQueryIR(
      endpointQuery,
      schemas,
      driver,
      workspace,
      {},
      null,
      relationSchemas
    );
    const endpointRows = await db.relation.runCompiledRelationQuery(
      endpointCompiled.sql,
      endpointCompiled.params
    );
    expect(endpointRows.map(row => row.out_entity_id)).toEqual([entityC.id]);

    // An empty SQL visibility policy gates which relations are returned without materializing
    // the workspace's relation ids in application code.
    const gatedCompiled = compileEntityQueryIR(
      { schemaId: relationSchema.id, root: { kind: 'and', children: [] } },
      schemas,
      driver,
      workspace,
      {
        relationVisibility: {
          entitySchemaIds: [schema.id],
          endpointScopes: [],
          ownerIds: [],
          allOwners: false
        }
      },
      null,
      relationSchemas
    );
    const gatedRows = await db.relation.runCompiledRelationQuery(
      gatedCompiled.sql,
      gatedCompiled.params
    );
    expect(gatedRows).toHaveLength(0);

    const missingSchema = await createSchema(db, workspace, { name: 'Deleted endpoint schema' });
    const danglingEndpoint = await createFixtureEntity(db, workspace, missingSchema.id, {
      name: 'Dangling endpoint'
    });
    const danglingRelation = await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: relationSchema.id,
      in_entity_id: danglingEndpoint.id,
      out_entity_id: entityB.id,
      data: { status: 'dangling' },
      created_at: new Date(),
      updated_at: new Date()
    });
    await db.catalog.deleteSchema(workspace, missingSchema.id);

    const ownerWideCompiled = compileEntityQueryIR(
      { schemaId: relationSchema.id, root: { kind: 'and', children: [] } },
      schemas,
      driver,
      workspace,
      {
        relationVisibility: {
          entitySchemaIds: [schema.id],
          endpointScopes: [],
          ownerIds: [],
          allOwners: true
        }
      },
      null,
      relationSchemas
    );
    const ownerWideRows = await db.relation.runCompiledRelationQuery(
      ownerWideCompiled.sql,
      ownerWideCompiled.params
    );
    expect(ownerWideRows.map(row => row.id)).toEqual(expect.arrayContaining([matching.id]));
    expect(ownerWideRows.map(row => row.id)).not.toContain(danglingRelation.id);
  });

  it('lists relations through listRelationsWithCount using the relation-rooted query engine (#2689)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'System' });
    const relationSchema = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Depends On',
      description: '',
      in_schema_ids: [schema.id],
      out_schema_ids: [schema.id],
      fields: [{ id: 'status', name: 'Status', type: 'text' }],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });
    const entityA = await createFixtureEntity(db, workspace, schema.id, { name: 'A' });
    const entityB = await createFixtureEntity(db, workspace, schema.id, { name: 'B' });
    await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: relationSchema.id,
      in_entity_id: entityA.id,
      out_entity_id: entityB.id,
      data: { status: 'active' },
      created_at: new Date(),
      updated_at: new Date()
    });

    const { listRelationsWithCount } = await import('../../domain/catalog/entityQueryOperations');
    const page = await listRelationsWithCount(db, workspace, null, {
      relationQuery: { schemaId: relationSchema.id, root: { kind: 'and', children: [] } }
    });
    expect(page.total).toBe(1);
    expect(page.items[0]!._schema.id).toBe(relationSchema.id);
    expect(page.items[0]!['status']).toBe('active');
  });

  it('resolves owner and lifecycle names (not just ids) for relation-rooted queries', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'System' });
    const now = new Date();

    const [platformTeam] = await db.workspace.replaceTeams(workspace, [
      {
        id: randomUUID(),
        workspace,
        name: 'Platform',
        sort_order: 0,
        color: null,
        description: '',
        created_at: now
      }
    ]);
    const [activeState] = await db.workspace.replaceLifecycleStates(workspace, [
      {
        id: randomUUID(),
        workspace,
        label: 'Active',
        color: '#000000',
        sort_order: 0,
        created_at: now
      }
    ]);

    const relationSchema = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Depends On',
      description: '',
      in_schema_ids: [schema.id],
      out_schema_ids: [schema.id],
      fields: [],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });
    const entityA = await createFixtureEntity(db, workspace, schema.id, { name: 'A' });
    const entityB = await createFixtureEntity(db, workspace, schema.id, { name: 'B' });
    await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: relationSchema.id,
      in_entity_id: entityA.id,
      out_entity_id: entityB.id,
      data: {},
      owner: platformTeam!.id,
      lifecycle: activeState!.id,
      created_at: new Date(),
      updated_at: new Date()
    });

    const { listRelationsWithCount } = await import('../../domain/catalog/entityQueryOperations');
    const page = await listRelationsWithCount(db, workspace, null, {
      relationQuery: { schemaId: relationSchema.id, root: { kind: 'and', children: [] } }
    });

    expect(page.items[0]!._owner).toEqual({ id: platformTeam!.id, name: 'Platform' });
    expect(page.items[0]!._lifecycle).toEqual({ id: activeState!.id, name: 'Active' });
  });

  it('paginates relation-rooted queries via SQL LIMIT/OFFSET with an accurate total across pages (#2700)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'System' });
    const relationSchema = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Depends On',
      description: '',
      in_schema_ids: [schema.id],
      out_schema_ids: [schema.id],
      fields: [],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });
    const entities = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        createFixtureEntity(db, workspace, schema.id, { name: `E${i}` })
      )
    );
    for (let i = 0; i < 5; i++) {
      await db.relation.createRelation({
        id: randomUUID(),
        workspace,
        schema_id: relationSchema.id,
        in_entity_id: entities[i]!.id,
        out_entity_id: entities[i + 1]!.id,
        data: {},
        created_at: new Date(),
        updated_at: new Date()
      });
    }

    const { listRelationsWithCount } = await import('../../domain/catalog/entityQueryOperations');
    const relationQuery = {
      schemaId: relationSchema.id,
      root: { kind: 'and' as const, children: [] }
    };

    const firstPage = await listRelationsWithCount(db, workspace, null, {
      relationQuery,
      limit: 2,
      offset: 0
    });
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.total).toBe(5);

    const secondPage = await listRelationsWithCount(db, workspace, null, {
      relationQuery,
      limit: 2,
      offset: 2
    });
    expect(secondPage.items).toHaveLength(2);
    expect(secondPage.total).toBe(5);

    const lastPage = await listRelationsWithCount(db, workspace, null, {
      relationQuery,
      limit: 2,
      offset: 4
    });
    expect(lastPage.items).toHaveLength(1);
    expect(lastPage.total).toBe(5);

    // No overlap between pages, and every relation is reachable across pages.
    const allIds = new Set(
      [...firstPage.items, ...secondPage.items, ...lastPage.items].map(item => item._uid)
    );
    expect(allIds.size).toBe(5);

    const pastEnd = await listRelationsWithCount(db, workspace, null, {
      relationQuery,
      limit: 2,
      offset: 10
    });
    expect(pastEnd.items).toHaveLength(0);
    expect(pastEnd.total).toBe(5);
  });

  it('paginates entity-rooted queries in SQL and counts collection-scoped matches (#2713)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const schema = await createSchema(db, workspace, { name: 'System' });
    const entities = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        createFixtureEntity(db, workspace, schema.id, { name: `E${i}` })
      )
    );
    const user = await createFixtureUser(db);
    const collection = await db.view.createCollection({
      id: randomUUID(),
      workspace,
      user_id: user.id,
      name: 'Selected systems',
      created_at: new Date(),
      updated_at: new Date()
    });
    for (const index of [1, 3, 5]) {
      await db.view.addCollectionEntity(
        user.id,
        workspace,
        collection.id,
        entities[index]!.id,
        new Date()
      );
    }

    const authCtx = buildAuthorizationContext({
      userId: user.id,
      globalRoles: [],
      workspaceRole: 'admin',
      schemas: [schema],
      entities,
      grants: []
    });
    const entityQuery: EntityQuery = {
      schemaId: schema.id,
      root: { kind: 'and', children: [] }
    };
    const options = { entityQuery, collectionId: collection.id, view: 'summary' as const };

    const firstPage = await listEntitiesWithCount(db, workspace, authCtx, {
      ...options,
      limit: 2,
      offset: 0
    });
    expect(firstPage.items.map(item => item._uid)).toEqual([entities[1]!.id, entities[3]!.id]);
    expect(firstPage.total).toBe(3);

    const secondPage = await listEntitiesWithCount(db, workspace, authCtx, {
      ...options,
      limit: 2,
      offset: 2
    });
    expect(secondPage.items.map(item => item._uid)).toEqual([entities[5]!.id]);
    expect(secondPage.total).toBe(3);

    expect(
      await countEntities(db, workspace, authCtx, {
        entityQuery,
        collectionId: collection.id
      })
    ).toBe(3);
  });

  it('executes entity-valued relation field traversal end to end (#2670)', async () => {
    const db = getDb();
    const workspace = await createFixtureWorkspace(db);
    const systemSchema = await createSchema(db, workspace, { name: 'System' });
    const dataEntitySchema = await createSchema(db, workspace, { name: 'Data Entity' });
    const dataFlowSchema = await db.relation.createRelationSchema({
      id: randomUUID(),
      workspace,
      name: 'Data Flow',
      description: '',
      in_schema_ids: [systemSchema.id],
      out_schema_ids: [systemSchema.id],
      fields: [
        {
          id: 'data',
          name: 'Data',
          type: 'entityRelation',
          requirementLevel: 'optional',
          schemaId: dataEntitySchema.id,
          minCount: 0,
          maxCount: -1
        }
      ],
      groups: [],
      shared_field_group_links: [],
      color: null,
      icon: null,
      created_at: new Date(),
      updated_at: new Date()
    });

    const systemA = await createFixtureEntity(db, workspace, systemSchema.id, {
      name: 'System A'
    });
    const systemB = await createFixtureEntity(db, workspace, systemSchema.id, {
      name: 'System B'
    });
    const address = await createFixtureEntity(db, workspace, dataEntitySchema.id, {
      name: 'Address'
    });
    const order = await createFixtureEntity(db, workspace, dataEntitySchema.id, {
      name: 'Order'
    });
    const dataFlow = await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: dataFlowSchema.id,
      in_entity_id: systemA.id,
      out_entity_id: systemB.id,
      data: { data: [address.id] },
      created_at: new Date(),
      updated_at: new Date()
    });
    await db.relation.createRelation({
      id: randomUUID(),
      workspace,
      schema_id: dataFlowSchema.id,
      in_entity_id: systemA.id,
      out_entity_id: systemB.id,
      data: { data: [order.id] },
      created_at: new Date(),
      updated_at: new Date()
    });

    const schemas: SchemaCatalog = new Map([
      [systemSchema.id, systemSchema],
      [dataEntitySchema.id, dataEntitySchema]
    ]);
    const relationSchemas = new Map([[dataFlowSchema.id, dataFlowSchema]]);

    // Forward: relation-rooted query filtering by a field on the referenced Data Entity.
    const forwardQuery: EntityQuery = {
      schemaId: dataFlowSchema.id,
      root: {
        kind: 'predicate',
        path: [{ kind: 'relationForward', fieldId: 'data' }],
        fieldId: '_name',
        op: 'equals',
        value: 'Address'
      }
    };
    const forwardValidation = validateEntityQueryIR(forwardQuery, schemas, null, relationSchemas);
    expect(forwardValidation.ok, JSON.stringify(forwardValidation)).toBe(true);
    const forwardCompiled = compileEntityQueryIR(
      forwardQuery,
      schemas,
      driver,
      workspace,
      {},
      null,
      relationSchemas
    );
    const forwardRows = await db.relation.runCompiledRelationQuery(
      forwardCompiled.sql,
      forwardCompiled.params
    );
    expect(forwardRows.map(row => row.id)).toEqual([dataFlow.id]);

    // Backward: entity-rooted query starting from the Data Entity, traversing back through the
    // Data Flow relation's `data` field, then out to the opposite (`out`) endpoint entity.
    const backwardQuery: EntityQuery = {
      schemaId: dataEntitySchema.id,
      root: {
        kind: 'predicate',
        path: [
          { kind: 'relationBackward', fieldId: 'data', relationSchemaId: dataFlowSchema.id },
          { kind: 'endpoint', direction: 'out' }
        ],
        fieldId: '_id',
        op: 'equals',
        value: systemB.id
      }
    };
    const backwardValidation = validateEntityQueryIR(backwardQuery, schemas, null, relationSchemas);
    expect(backwardValidation.ok, JSON.stringify(backwardValidation)).toBe(true);
    const backwardCompiled = compileEntityQueryIR(
      backwardQuery,
      schemas,
      driver,
      workspace,
      {},
      null,
      relationSchemas
    );
    const backwardRows = await db.catalog.runCompiledEntityQuery(
      backwardCompiled.sql,
      backwardCompiled.params
    );
    expect(backwardRows.map(row => row.id).sort()).toEqual([address.id, order.id].sort());

    // relationExists: does any Data Flow relation reference this Data Entity via `data`.
    const existsQuery: EntityQuery = {
      schemaId: dataEntitySchema.id,
      root: {
        kind: 'relationExists',
        path: [{ kind: 'relationBackward', fieldId: 'data', relationSchemaId: dataFlowSchema.id }]
      }
    };
    const existsValidation = validateEntityQueryIR(existsQuery, schemas, null, relationSchemas);
    expect(existsValidation.ok, JSON.stringify(existsValidation)).toBe(true);
    const existsCompiled = compileEntityQueryIR(
      existsQuery,
      schemas,
      driver,
      workspace,
      {},
      null,
      relationSchemas
    );
    const existsRows = await db.catalog.runCompiledEntityQuery(
      existsCompiled.sql,
      existsCompiled.params
    );
    expect(existsRows.map(row => row.id).sort()).toEqual([address.id, order.id].sort());
  });
});
