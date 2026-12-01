import { describe, expect, test } from 'vitest';
import type { RelationRecord } from '@arch-register/api-types/relationContract';
import type { RelationSchema } from '@arch-register/api-types/relationSchemaContract';
import { buildRowChanges } from '../entities/components/entityGridColumns';
import { buildRelationGridColumns, type RelationGridContext } from './relationGridColumns';

const schema = {
  id: 'r1',
  name: 'Consumes',
  in: { schemaIds: 'any', label: 'Consumer' },
  out: { schemaIds: 'any', label: 'Provider' },
  fields: [
    { id: 'note', name: 'Note', type: 'text', requirementLevel: 'required' },
    {
      id: 'kind',
      name: 'Kind',
      type: 'select',
      requirementLevel: null,
      options: [
        { value: 'sync', label: 'Sync' },
        { value: 'old', label: 'Old', retired: true }
      ]
    },
    { id: 'calc', name: 'Calc', type: 'derived', requirementLevel: 'optional' },
    { id: 'locked', name: 'Locked', type: 'text', requirementLevel: null, groupId: 'g' }
  ]
} as unknown as RelationSchema;

const context: RelationGridContext = {
  teams: [{ id: 't1', name: 'Platform' }],
  lifecycleStates: [{ id: 'l1', label: 'Live' }],
  entityOptions: () => [],
  getFieldAccess: field => (field.groupId === 'g' ? 'view' : 'edit')
};

const specs = buildRelationGridColumns(schema, context);
const spec = (id: string) => specs.find(s => s.id === id)!;
const relation = {
  _uid: 'rel-1',
  _in: { id: 'a', name: 'App A' },
  _out: { id: 'b', name: 'App B' },
  _owner: null,
  _lifecycle: null
} as unknown as RelationRecord;

describe('buildRelationGridColumns', () => {
  test('endpoints are read-only and labelled from the schema', () => {
    expect(spec('_in').label).toBe('Consumer');
    expect(spec('_in').editable).toBe(false);
    expect(spec('_out').read(relation)).toBe('App B');
    expect(spec('_out').editable).toBe(false);
  });

  test('derived and restricted fields are read-only, others editable', () => {
    expect(spec('calc').editable).toBe(false);
    expect(spec('locked').editable).toBe(false);
    expect(spec('note').editable).toBe(true);
    expect(spec('_owner').editable).toBe(true);
  });

  test('validates required fields and offers only active select options', () => {
    expect(spec('note').validate('')).toBe('Note is required');
    expect(spec('kind').options).toEqual([{ value: 'sync', label: 'Sync' }]);
  });

  test('builds a patch from staged cells and ignores read-only columns', () => {
    expect(
      buildRowChanges(specs, relation, { note: 'hi', _owner: 't1', _in: 'x', calc: 1 })
    ).toEqual({ note: 'hi', _owner: 't1' });
  });
});
