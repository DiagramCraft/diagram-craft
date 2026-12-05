import { describe, expect, it } from 'vitest';
import {
  inboxItemCreateSchema,
  integrationCaseCreateSchema
} from './integrationGovernanceContract';

const caseBase = {
  caseKind: 'external.review',
  subjectType: 'entity',
  subjectId: 'e-1',
  idempotencyKey: 'k-1'
};

describe('integration governance capability targets', () => {
  it('rejects unknown capabilities on inbox-item creation', () => {
    const result = inboxItemCreateSchema.safeParse({
      action: 'approve',
      target: { type: 'capability', capability: 'ent.aprove' },
      idempotencyKey: 'k-1'
    });
    expect(result.success).toBe(false);
  });

  it('rejects unknown capabilities on case creation', () => {
    const result = integrationCaseCreateSchema.safeParse({
      ...caseBase,
      inboxItems: [{ action: 'approve', target: { type: 'capability', capability: 'nope' } }]
    });
    expect(result.success).toBe(false);
  });

  it('accepts valid capability targets', () => {
    expect(
      inboxItemCreateSchema.safeParse({
        action: 'approve',
        target: { type: 'capability', capability: 'ent.approve' },
        idempotencyKey: 'k-1'
      }).success
    ).toBe(true);
    expect(
      integrationCaseCreateSchema.safeParse({
        ...caseBase,
        inboxItems: [
          { action: 'approve', target: { type: 'capability', capability: 'ent.approve' } }
        ]
      }).success
    ).toBe(true);
  });
});
