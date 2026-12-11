import { describe, expect, it, vi } from 'vitest';
import type { AssessmentField } from '@arch-register/api-types/assessmentContract';
import type { SchemaField, SchemaGroup } from '@arch-register/api-types/schemaContract';
import {
  buildDerivedPlan,
  buildEnumValueLookup,
  evaluateDerivedFields,
  materializeDerivedFields,
  validateDerivedFieldGroupAccess
} from './derivedFields';

const field = (id: string, type: AssessmentField['type'] = 'text'): AssessmentField => {
  if (type === 'derived') {
    return {
      id,
      label: id,
      type,
      requirementLevel: 'optional',
      expression: 'assessment.input',
      resultType: 'text'
    };
  }
  return { id, label: id, type, requirementLevel: 'optional' } as AssessmentField;
};

const context = { objectType: 'assessment' as const, objectId: 'assessment-1' };
const entityContext = { objectType: 'entity' as const, objectId: 'entity-1' };

const schemaText = (id: string, groupId?: string): SchemaField => ({
  id,
  name: id,
  type: 'text',
  ...(groupId ? { groupId } : {})
});

const derivedSchemaText = (id: string, expression: string, groupId?: string): SchemaField => ({
  id,
  name: id,
  type: 'derived',
  requirementLevel: 'optional',
  expression,
  resultType: 'text',
  ...(groupId ? { groupId } : {})
});

describe('derived select results', () => {
  const field = (enumId?: string): SchemaField =>
    ({
      id: 'status',
      name: 'status',
      type: 'derived',
      requirementLevel: 'optional',
      expression: 'entity.raw',
      resultType: 'select',
      enumId
    }) as SchemaField;
  const fields = [schemaText('raw'), field('e1')];
  const context = { objectType: 'entity' as const, objectId: 'x' };
  const enums = buildEnumValueLookup([
    { id: 'e1', options: [{ value: 'a' }, { value: 'retired' }] }
  ]);
  const run = (raw: string, lookup?: ReturnType<typeof buildEnumValueLookup>) =>
    materializeDerivedFields(
      fields,
      { raw },
      context,
      [],
      undefined,
      new Date(),
      undefined,
      lookup
    );

  it('keeps a value that is an option of the enum, including retired ones', () => {
    expect(run('a', enums).status).toBe('a');
    expect(run('retired', enums).status).toBe('retired');
  });

  it('omits a value that is not an option of the enum', () => {
    expect(run('typo', enums)).not.toHaveProperty('status');
  });

  it('omits the value when the enum is unknown', () => {
    expect(run('a', buildEnumValueLookup([]))).not.toHaveProperty('status');
  });

  it('does not validate when no enum lookup is supplied', () => {
    expect(run('typo').status).toBe('typo');
  });
});

describe('derived fields', () => {
  it.each(['entity[entity.other]', "entity['a' + 'b']", 'isBlank(entity)', '{ x: entity }'])(
    'rejects untracked root access in %s',
    expression => {
      expect(() =>
        buildDerivedPlan([schemaText('other'), derivedSchemaText('d', expression)], 'entity')
      ).toThrow(/by name|Invalid expression/);
    }
  );

  it('rejects unknown entity references and allows _in/_out only for relations', () => {
    expect(() =>
      buildDerivedPlan([schemaText('a'), derivedSchemaText('d', 'entity.missing')], 'entity')
    ).toThrow(/unknown entity field 'missing'/);
    expect(() =>
      buildDerivedPlan([schemaText('a'), derivedSchemaText('d', 'entity._in')], 'entity')
    ).toThrow(/unknown entity field '_in'/);
    expect(() =>
      buildDerivedPlan([schemaText('a'), derivedSchemaText('d', 'relation._in')], 'relation')
    ).not.toThrow();
  });

  it('orders derived fields by dependencies regardless of declaration order', () => {
    const plan = buildDerivedPlan(
      [
        derivedSchemaText('c', "entity['b']"),
        derivedSchemaText('b', 'entity.a'),
        derivedSchemaText('a', 'entity.base'),
        schemaText('base')
      ],
      'entity'
    );
    expect(plan.fields.map(f => f.id)).toEqual(['a', 'b', 'c']);
  });

  it('evaluates entity references in dependency order and materializes typed values', () => {
    const fields: AssessmentField[] = [
      field('input'),
      {
        id: 'amount',
        label: 'Amount',
        type: 'derived',
        requirementLevel: 'optional',
        expression: 'assessment.input + 2',
        resultType: 'number'
      },
      {
        id: 'summary',
        label: 'Summary',
        type: 'derived',
        requirementLevel: 'optional',
        expression: 'assessment.amount + 3',
        resultType: 'number'
      }
    ];

    expect(materializeDerivedFields(fields, { input: 5 }, context)).toEqual({
      input: 5,
      amount: 7,
      summary: 10
    });
  });

  it('evaluates one-hop dependent aggregates and currency results', () => {
    const fields: SchemaField[] = [
      {
        id: 'annual_cost',
        name: 'Annual cost',
        type: 'currency'
      },
      {
        id: 'contracts',
        name: 'Contracts',
        type: 'typedRelation',
        relationSchemaId: 'system-contract',
        direction: 'in',
        minCount: 0,
        maxCount: -1
      },
      {
        id: 'total_cost',
        name: 'Total cost',
        type: 'derived',
        requirementLevel: 'optional',
        expression: "{ amount: entity.contracts.map(.annual_cost.amount).sum(), currency: 'USD' }",
        resultType: 'currency'
      }
    ];

    expect(
      materializeDerivedFields(fields, {}, entityContext, [], {
        contracts: [
          { annual_cost: { amount: 1200, currency: 'USD' } },
          { annual_cost: { amount: 800, currency: 'USD' } }
        ]
      })
    ).toEqual({
      total_cost: { amount: 2000, currency: 'USD' }
    });
  });

  it('coerces duration results from objects and strings and drops invalid ones', () => {
    const durationField = (id: string, expression: string): SchemaField => ({
      id,
      name: id,
      type: 'derived',
      requirementLevel: 'optional',
      expression,
      resultType: 'duration'
    });
    const fields: SchemaField[] = [
      durationField('as_object', "{ amount: 3, unit: 'years' }"),
      durationField('as_string', "'6m'"),
      durationField('negative', "{ amount: -1, unit: 'days' }"),
      durationField('bad_unit', "{ amount: 1, unit: 'decades' }"),
      durationField('empty', "''")
    ];

    expect(materializeDerivedFields(fields, {}, entityContext, [])).toEqual({
      as_object: { amount: 3, unit: 'years' },
      as_string: { amount: 6, unit: 'months' }
    });
  });

  it('supports multiplicative relation aggregates with null filtering and integer results', () => {
    const fields: SchemaField[] = [
      {
        id: 'mitigating_controls',
        name: 'Mitigating controls',
        type: 'typedRelation',
        relationSchemaId: 'risk-control',
        direction: 'in',
        minCount: 0,
        maxCount: -1
      },
      {
        id: 'risk_coverage',
        name: 'Risk Coverage',
        type: 'derived',
        requirementLevel: 'optional',
        expression:
          "entity.mitigating_controls.filter(.coverage != null && (.effectiveness == 'none' || .effectiveness == 'partial' || .effectiveness == 'substantial' || .effectiveness == 'full')).count() == 0 ? null : round(entity.mitigating_controls.filter(.coverage != null && (.effectiveness == 'none' || .effectiveness == 'partial' || .effectiveness == 'substantial' || .effectiveness == 'full')).map(.coverage * (.effectiveness == 'none' ? 0 : .effectiveness == 'partial' ? 0.5 : .effectiveness == 'substantial' ? 0.75 : 1) / -100 + 1).product() * -100 + 100)",
        resultType: 'number'
      }
    ];

    expect(
      materializeDerivedFields(fields, {}, entityContext, [], {
        mitigating_controls: [
          { coverage: 90, effectiveness: 'substantial' },
          { coverage: 60, effectiveness: 'partial' }
        ]
      }).risk_coverage
    ).toBe(77);
    expect(
      materializeDerivedFields(fields, {}, entityContext, [], {
        mitigating_controls: [
          { coverage: null, effectiveness: 'full' },
          { coverage: 80, effectiveness: 'unknown' }
        ]
      }).risk_coverage
    ).toBeUndefined();
    expect(
      materializeDerivedFields(fields, {}, entityContext, [], { mitigating_controls: [] })
        .risk_coverage
    ).toBeUndefined();
  });

  it('calculates nested capability levels from projected parents', () => {
    const fields: SchemaField[] = [
      {
        id: 'parent',
        name: 'Parent',
        type: 'containment',
        schemaId: 'business-capability',
        minCount: 0,
        maxCount: 1
      },
      {
        id: 'capability_level',
        name: 'Capability Level',
        type: 'derived',
        requirementLevel: 'optional',
        expression:
          "entity.parent == null ? 'L1' : `L${toNumber(entity.parent.capability_level.replace('L', '')) + 1}`",
        resultType: 'text'
      }
    ];
    const levelPlan = buildDerivedPlan(fields);

    expect(
      materializeDerivedFields(fields, { parent: [] }, entityContext, [], { parent: null })
        .capability_level
    ).toBe('L1');
    expect(
      materializeDerivedFields(fields, { parent: ['parent-1'] }, entityContext, [], {
        parent: { capability_level: 'L1' }
      }).capability_level
    ).toBe('L2');
    expect(
      evaluateDerivedFields(levelPlan, { parent: ['parent-2'] }, entityContext, new Set(), {
        parent: { capability_level: 'L2' }
      }).capability_level
    ).toBe('L3');
  });

  it('defers relation-dependent fields until a relationship projection is available', () => {
    const fields: SchemaField[] = [
      {
        id: 'parent',
        name: 'Parent',
        type: 'containment',
        schemaId: 'business-capability',
        minCount: 0,
        maxCount: 1
      },
      {
        id: 'capability_level',
        name: 'Capability Level',
        type: 'derived',
        requirementLevel: 'optional',
        expression:
          "entity.parent == null ? 'L1' : `L${toNumber(entity.parent.capability_level.replace('L', '')) + 1}`",
        resultType: 'text'
      }
    ];
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      expect(materializeDerivedFields(fields, { parent: [] }, entityContext)).toEqual({
        parent: []
      });
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it('rejects unsupported identifiers outside entity', () => {
    expect(() => buildDerivedPlan([derivedSchemaText('invalid', 'workspace.secret')])).toThrow(
      /workspace/
    );
  });

  it('omits derived values when an input is missing or the result has the wrong type', () => {
    const fields: AssessmentField[] = [
      field('input'),
      {
        id: 'derived',
        label: 'Derived',
        type: 'derived',
        requirementLevel: 'optional',
        expression: 'assessment.input',
        resultType: 'number'
      }
    ];
    const plan = buildDerivedPlan(fields);

    expect(evaluateDerivedFields(plan, { input: '' }, context)).toEqual({ input: '' });
    expect(evaluateDerivedFields(plan, { input: 'not a number' }, context)).toEqual({
      input: 'not a number'
    });
  });

  it('rejects unknown references and cycles', () => {
    expect(() =>
      buildDerivedPlan([
        field('input'),
        {
          id: 'derived',
          label: 'Derived',
          type: 'derived',
          requirementLevel: 'optional',
          expression: 'assessment.missing',
          resultType: 'text'
        }
      ])
    ).toThrow(/unknown assessment field/);

    const cyclic = [
      {
        id: 'first',
        label: 'First',
        type: 'derived' as const,
        requirementLevel: 'optional' as const,
        expression: 'assessment.second',
        resultType: 'text' as const
      },
      {
        id: 'second',
        label: 'Second',
        type: 'derived' as const,
        requirementLevel: 'optional' as const,
        expression: 'assessment.first',
        resultType: 'text' as const
      }
    ];
    expect(() => buildDerivedPlan(cyclic)).toThrow(/Cyclic derived field dependency/);
  });

  it('rejects an unrestricted derived field that references a restricted field', () => {
    expect(() =>
      validateDerivedFieldGroupAccess(
        [schemaText('salary', 'hr'), derivedSchemaText('salary_copy', 'entity.salary')],
        [{ id: 'hr', name: 'HR', accessControl: { teamIds: ['team-hr'] } }]
      )
    ).toThrow(/salary_copy.*salary/);
  });

  it('rejects a derived field that references a field with an unresolved group', () => {
    expect(() =>
      validateDerivedFieldGroupAccess(
        [schemaText('salary', 'missing'), derivedSchemaText('salary_copy', 'entity.salary')],
        []
      )
    ).toThrow(/salary_copy.*salary.*unresolved field group.*missing/);
  });

  it('removes legacy derived values with unresolved direct and transitive dependencies', () => {
    const fields = [
      schemaText('salary', 'missing'),
      derivedSchemaText('salary_copy', 'entity.salary'),
      derivedSchemaText('salary_label', 'entity.salary_copy')
    ];

    expect(
      materializeDerivedFields(
        fields,
        { salary: 'secret', salary_copy: 'secret', salary_label: 'secret' },
        entityContext,
        []
      )
    ).toEqual({ salary: 'secret' });
  });

  it('removes a derived value whose own group is unresolved', () => {
    expect(
      materializeDerivedFields(
        [schemaText('input'), derivedSchemaText('output', 'entity.input', 'missing')],
        { input: 'value', output: 'stale' },
        entityContext,
        []
      )
    ).toEqual({ input: 'value' });
  });

  it('allows a derived field in an equally or more restrictive group', () => {
    const fields = [
      schemaText('salary', 'hr'),
      derivedSchemaText('salary_copy', 'entity.salary', 'hr-only')
    ];
    const groups: SchemaGroup[] = [
      { id: 'hr', name: 'HR', accessControl: { teamIds: ['team-hr', 'team-payroll'] } },
      { id: 'hr-only', name: 'HR only', accessControl: { teamIds: ['team-hr'] } }
    ];

    expect(() => validateDerivedFieldGroupAccess(fields, groups)).not.toThrow();
  });

  it('rejects a derived group that is broader than any restricted dependency', () => {
    expect(() =>
      validateDerivedFieldGroupAccess(
        [
          schemaText('salary', 'hr'),
          schemaText('bonus', 'payroll'),
          derivedSchemaText('compensation', 'entity.salary + entity.bonus', 'combined')
        ],
        [
          { id: 'hr', name: 'HR', accessControl: { teamIds: ['team-hr'] } },
          { id: 'payroll', name: 'Payroll', accessControl: { teamIds: ['team-payroll'] } },
          {
            id: 'combined',
            name: 'Combined',
            accessControl: { teamIds: ['team-hr', 'team-payroll'] }
          }
        ]
      )
    ).toThrow(/compensation.*salary/);
  });

  it('applies the restriction transitively through derived dependencies', () => {
    expect(() =>
      validateDerivedFieldGroupAccess(
        [
          schemaText('salary', 'hr'),
          derivedSchemaText('salary_copy', 'entity.salary', 'hr'),
          derivedSchemaText('salary_label', 'entity.salary_copy')
        ],
        [{ id: 'hr', name: 'HR', accessControl: { teamIds: ['team-hr'] } }]
      )
    ).toThrow(/salary_label.*salary/);
  });
});

describe('time-aware derived fields', () => {
  const reviewStatus: SchemaField = {
    id: 'review_status',
    name: 'Review Status',
    type: 'derived',
    requirementLevel: 'optional',
    resultType: 'text',
    recalc_interval: 'daily',
    expression:
      "daysBetween(entity.now, entity.review_date) == null ? 'incomplete' " +
      ": daysBetween(entity.now, entity.review_date) < 0 ? 'overdue' " +
      ": daysBetween(entity.now, entity.review_date) <= 30 ? 'approaching' : 'current'"
  };
  const fields: SchemaField[] = [
    { id: 'review_date', name: 'Review Date', type: 'date' } as SchemaField,
    reviewStatus
  ];
  const now = new Date('2026-03-01T00:00:00.000Z');

  it.each([
    ['2026-02-01', 'overdue'],
    ['2026-03-20', 'approaching'],
    ['2026-06-01', 'current'],
    [undefined, 'incomplete']
  ])('buckets review_date %s as %s against a fixed now', (reviewDate, expected) => {
    const result = materializeDerivedFields(
      fields,
      reviewDate === undefined ? {} : { review_date: reviewDate },
      entityContext,
      [],
      undefined,
      now
    );
    expect(result['review_status']).toBe(expected);
  });

  it('flags review_status as time-dependent and keeps its cadence', () => {
    const plan = buildDerivedPlan(fields, 'entity');
    expect(plan.timeDependentFieldIds.has('review_status')).toBe(true);
    expect(plan.fields.find(f => f.id === 'review_status')?.recalcInterval).toBe('daily');
  });

  it('defaults a now-referencing field without recalc_interval to daily', () => {
    const plan = buildDerivedPlan(
      [
        { id: 'd', name: 'd', type: 'date' } as SchemaField,
        derivedSchemaText('when_due', "daysBetween(entity.now, entity.d) < 0 ? 'past' : 'future'")
      ],
      'entity'
    );
    expect(plan.fields.find(f => f.id === 'when_due')?.recalcInterval).toBe('daily');
  });

  it('rejects recalc_interval on a field that does not reference now', () => {
    expect(() =>
      buildDerivedPlan(
        [{ ...derivedSchemaText('label', "'x'"), recalc_interval: 'hourly' } as SchemaField],
        'entity'
      )
    ).toThrow(/recalc_interval/);
  });
});

describe('vendor-style derived fields over entity.referrers', () => {
  const fields: SchemaField[] = [
    {
      id: 'spend',
      name: 'Spend',
      type: 'derived',
      resultType: 'currency',
      expression: 'sumCurrency((entity.referrers ?? []).map(.annual_cost), entity.fx)'
    } as SchemaField,
    {
      id: 'next_renewal',
      name: 'Next Renewal',
      type: 'derived',
      resultType: 'text',
      recalc_interval: 'daily',
      expression: 'earliestOnOrAfter((entity.referrers ?? []).map(.contract_end), entity.now)'
    } as SchemaField
  ];
  const now = new Date('2026-03-01T00:00:00.000Z');
  const run = (referrers: unknown[]) =>
    materializeDerivedFields(
      fields,
      {},
      { objectType: 'entity', objectId: 'v1' },
      [],
      { referrers },
      now
    );

  it('sums annual cost and picks the earliest upcoming end date', () => {
    expect(
      run([
        { annual_cost: { amount: 100, currency: 'USD' }, contract_end: '2026-02-01' },
        { annual_cost: { amount: 50, currency: 'USD' }, contract_end: '2026-09-01' },
        { annual_cost: { amount: 25, currency: 'USD' }, contract_end: '2026-05-01' }
      ])
    ).toMatchObject({
      spend: { amount: 175, currency: 'USD' },
      next_renewal: '2026-05-01'
    });
  });

  it('tolerates a context without referrers', () => {
    const result = materializeDerivedFields(
      fields,
      {},
      { objectType: 'entity', objectId: 'v1' },
      [],
      {},
      now
    );
    expect(result['spend']).toBeUndefined();
    expect(result['next_renewal']).toBeUndefined();
  });

  it('omits both values when there are no contracts', () => {
    const result = run([]);
    expect(result['spend']).toBeUndefined();
    expect(result['next_renewal']).toBeUndefined();
  });

  describe('currency conversion', () => {
    const mixed = [
      { annual_cost: { amount: 100, currency: 'USD' }, contract_end: '2026-09-01' },
      { annual_cost: { amount: 80, currency: 'EUR' }, contract_end: '2026-09-01' }
    ];
    const runWithFx = (
      referrers: unknown[],
      fx?: { targetCurrency: string; rates: Record<string, number> }
    ) =>
      materializeDerivedFields(
        fields,
        {},
        { objectType: 'entity', objectId: 'v1' },
        [],
        { referrers },
        now,
        fx
      );

    it('converts every contract to the target currency when rates are available', () => {
      const result = runWithFx(mixed, { targetCurrency: 'USD', rates: { USD: 1, EUR: 0.8 } });
      expect(result['spend']).toEqual({ amount: 200, currency: 'USD' });
    });

    it('omits spend for mixed currencies without rates, but keeps single-currency totals', () => {
      expect(runWithFx(mixed)['spend']).toBeUndefined();
      expect(runWithFx([mixed[0]])['spend']).toEqual({ amount: 100, currency: 'USD' });
    });

    it('omits spend when a needed rate is missing', () => {
      const result = runWithFx(mixed, { targetCurrency: 'USD', rates: { USD: 1 } });
      expect(result['spend']).toBeUndefined();
    });

    it('treats a field that reads entity.fx as time-dependent', () => {
      const plan = buildDerivedPlan(fields, 'entity');
      expect(plan.timeDependentFieldIds.has('spend')).toBe(true);
    });
  });
});
