import { describe, expect, test } from 'vitest';
import type { EntityRecord } from '@arch-register/api-types/entityContract';
import type { EntitySchema } from '@arch-register/api-types/schemaContract';
import {
  buildEntityGridColumns,
  formatReadOnlyValue,
  buildRowChanges,
  type EntityGridContext
} from './entityGridColumns';

const schema = {
  id: 's1',
  name: 'App',
  fields: [
    { id: 'title', name: 'Title', type: 'text', requirementLevel: 'required' },
    { id: 'size', name: 'Size', type: 'number', requirementLevel: null, min: 1, max: 10 },
    { id: 'tier', name: 'Tier', type: 'select', requirementLevel: null, enumId: 'e1' },
    { id: 'steward', name: 'Steward', type: 'principal', requirementLevel: null },
    { id: 'calc', name: 'Calc', type: 'derived', requirementLevel: 'optional' },
    { id: 'ext', name: 'Ext', type: 'text', requirementLevel: null, external_kind: 'ai' },
    { id: 'secret', name: 'Secret', type: 'text', requirementLevel: null, groupId: 'g' },
    {
      id: 'system',
      name: 'System',
      type: 'containment',
      requirementLevel: null,
      schemaId: 's1',
      minCount: 0,
      maxCount: 1
    },
    {
      id: 'dep',
      name: 'Depends on',
      type: 'reference',
      requirementLevel: null,
      schemaId: 's1',
      minCount: 0,
      maxCount: 2
    },
    {
      id: 'owns',
      name: 'Owns',
      type: 'typedRelation',
      requirementLevel: null,
      relationSchemaId: 'r1',
      direction: 'in',
      minCount: 0,
      maxCount: -1
    }
  ]
} as unknown as EntitySchema;

const context: EntityGridContext = {
  enums: [
    {
      id: 'e1',
      options: [
        { value: 'gold', label: 'Gold' },
        { value: 'old', label: 'Old', retired: true }
      ]
    }
  ] as never,
  teams: [{ id: 't1', name: 'Platform' }],
  lifecycleStates: [{ id: 'l1', label: 'Live' }],
  entityOptions: () => [{ value: 'a', label: 'Alpha' }],
  typedRelationTargets: () => 'any',
  principalOptions: [
    { value: 'user:u1', label: 'Ada' },
    { value: 'team:t1', label: 'Platform (team)' }
  ],
  relations: (_fieldId, entityId) =>
    entityId === 'e-1'
      ? [
          { uid: 'rel-1', otherEntityId: 'a' },
          { uid: 'rel-2', otherEntityId: 'b' }
        ]
      : [],
  getFieldAccess: field => (field.groupId === 'g' ? 'view' : 'edit')
};

const specs = buildEntityGridColumns(schema, context);
const spec = (id: string) => specs.find(s => s.id === id)!;
const entity = {
  _uid: 'e-1',
  _name: 'One',
  _owner: { id: 't1', name: 'Platform' }
} as EntityRecord;

describe('buildEntityGridColumns', () => {
  test('starts with name, owner and status', () => {
    expect(specs.slice(0, 3).map(s => s.id)).toEqual(['_name', '_owner', '_lifecycle']);
    expect(spec('_owner').read(entity)).toBe('t1');
    expect(spec('_owner').format('t1')).toBe('Platform');
  });

  test('derived, external and restricted-group fields are read-only', () => {
    expect(spec('calc').editable).toBe(false);
    expect(spec('ext').editable).toBe(false);
    expect(spec('secret').editable).toBe(false);
    expect(spec('secret').readOnlyReason).toMatch(/field group/);
    expect(spec('title').editable).toBe(true);
  });

  test('containment is edited as a single reference to the parent', () => {
    expect(spec('system').editable).toBe(true);
    expect(spec('system').editor).toBe('reference');
    const value = spec('system').read({ ...entity, system: ['a'] } as EntityRecord);
    expect(value).toBe('a');
    expect(spec('system').format(value)).toBe('Alpha');
    expect(spec('system').toChanges('b', entity)).toEqual({ system: ['b'] });
    expect(spec('system').toChanges(null, entity)).toEqual({ system: [] });
  });

  test('read-only references show entity names instead of ids', () => {
    const restricted = buildEntityGridColumns(schema, { ...context, getFieldAccess: () => 'view' });
    const system = restricted.find(s => s.id === 'system')!;
    expect(system.editable).toBe(false);
    expect(system.format(system.read({ ...entity, system: ['a'] } as EntityRecord))).toBe('Alpha');
  });

  test('principal cells show names and write principal objects', () => {
    const stored = { principal_type: 'user', principal_id: 'u1' };
    const value = spec('steward').read({ ...entity, steward: stored } as EntityRecord);
    expect(value).toBe('user:u1');
    expect(spec('steward').format(value)).toBe('Ada');
    expect(spec('steward').toChanges('team:t1', entity)).toEqual({
      steward: { principal_type: 'team', principal_id: 't1' }
    });
    expect(spec('steward').toChanges(null, entity)).toEqual({ steward: null });
  });

  test('validates required, ranges and cardinality', () => {
    expect(spec('title').validate('')).toBe('Title is required');
    expect(spec('title').validate('x')).toBeNull();
    expect(spec('size').validate(0)).toBe('Must be at least 1');
    expect(spec('size').validate(11)).toBe('Must be at most 10');
    expect(spec('size').validate(2.5)).toBe('Must be a whole number');
    expect(spec('dep').validate(['a', 'b', 'c'])).toBe('At most 2 allowed');
    expect(spec('_name').validate('  ')).toBe('Name is required');
  });

  test('select offers only non-retired options', () => {
    expect(spec('tier').options).toEqual([{ value: 'gold', label: 'Gold' }]);
  });
});

describe('buildRowChanges', () => {
  test('combines scalar edits', () => {
    expect(buildRowChanges(specs, entity, { title: 'New', size: 3, _owner: null })).toEqual({
      title: 'New',
      size: 3,
      _owner: null
    });
  });

  test('turns a typedRelation edit into create/delete deltas against existing relations', () => {
    expect(buildRowChanges(specs, entity, { owns: ['a', 'c'] })).toEqual({
      _relations: {
        owns: { create: [{ otherEntityId: 'c', data: {} }], delete: ['rel-2'] }
      }
    });
  });

  test('ignores read-only columns', () => {
    expect(buildRowChanges(specs, entity, { calc: 5, secret: 'x' })).toEqual({});
  });
});

describe('formatReadOnlyValue', () => {
  test('formats currency, duration and boolean values, also inside lists', () => {
    expect(formatReadOnlyValue('boolean')(true)).toBe('Yes');
    expect(formatReadOnlyValue('boolean')([true, false])).toBe('Yes, No');
    expect(formatReadOnlyValue('duration')({ amount: 3, unit: 'months' })).toBe('3 months');
    expect(
      formatReadOnlyValue('duration')([
        { amount: 1, unit: 'years' },
        { amount: 2, unit: 'weeks' }
      ])
    ).toBe('1 year, 2 weeks');
    expect(formatReadOnlyValue('currency')({ amount: 5, currency: 'EUR' })).not.toContain('{');
  });

  test('shows select labels and leaves empty values blank', () => {
    expect(formatReadOnlyValue('select', [{ value: 'g', label: 'Gold' }])('g')).toBe('Gold');
    expect(formatReadOnlyValue('text')(null)).toBe('');
    expect(formatReadOnlyValue('text')([])).toBe('');
    expect(formatReadOnlyValue('text')(['a', 'b'])).toBe('a, b');
  });
});

describe('derived columns', () => {
  test('use the result type to format the value', () => {
    const derivedSchema = {
      id: 's2',
      name: 'X',
      fields: [
        {
          id: 'cost',
          name: 'Cost',
          type: 'derived',
          resultType: 'duration',
          requirementLevel: 'optional'
        },
        {
          id: 'tier',
          name: 'Tier',
          type: 'derived',
          resultType: 'select',
          enumId: 'e1',
          requirementLevel: 'optional'
        }
      ]
    } as unknown as EntitySchema;
    const columns = buildEntityGridColumns(derivedSchema, context);
    const cost = columns.find(c => c.id === 'cost')!;
    const tier = columns.find(c => c.id === 'tier')!;
    expect(cost.editable).toBe(false);
    expect(cost.format({ amount: 2, unit: 'years' })).toBe('2 years');
    expect(tier.format('gold')).toBe('Gold');
  });
});
