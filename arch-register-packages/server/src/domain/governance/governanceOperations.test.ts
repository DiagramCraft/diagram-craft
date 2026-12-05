import { describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';
import {
  buildWorkspaceAuthorizationContext,
  type AuthorizationContext
} from '@arch-register/permissions';
import type {
  GovernanceAssignmentDbCreate,
  GovernanceAssignmentDbResult,
  GovernanceCaseDbCreate,
  GovernanceCaseDbResult,
  GovernanceEventDbResult
} from './db/governanceDatabase';
import type { GovernanceCaseListFilter } from './db/governanceDatabase';
import {
  decideGovernanceAssignment,
  createGovernanceCaseInTransaction,
  countMyGovernanceAssignments,
  countMySubmittedGovernanceCases,
  listMyGovernanceAssignments,
  listMySubmittedGovernanceCases,
  sendGovernanceCaseReminder,
  toApiCaseForContext,
  toApiEventForContext
} from './governanceOperations';
import type { GovernanceRegistry } from './governanceRegistry';

const authCtxMock = {
  userId: 'user-1',
  globalRoles: new Set(),
  globalPermissions: new Set(),
  workspaceRole: 'owner',
  workspaceRoles: new Map(),
  teamIds: new Set(),
  teamAssignments: [],
  teamRolesByTeam: new Map(),
  teams: [],
  schemas: new Map(),
  entities: new Map(),
  grants: []
} as unknown as AuthorizationContext;

vi.mock('../auth/authorization', () => ({
  // The actor comes from authCtx.userId, so the mocked context follows the event's user
  buildApiAuthCtx: vi.fn(async (_db: unknown, _ws: string, e: AuthenticatedEvent) => ({
    ...authCtxMock,
    userId: e.context.user.id
  })),
  buildApiEntityAuthCtx: vi.fn(async (_db: unknown, _ws: string, e: AuthenticatedEvent) => ({
    ...authCtxMock,
    userId: e.context.user.id
  })),
  requireWorkspaceCapability: vi.fn()
}));

vi.mock('../workspace/resolveWorkspace', () => ({
  resolveWorkspace: vi.fn(async () => 'ws-1')
}));

vi.mock('node:crypto', () => ({
  randomUUID: () => 'event-generated'
}));

const now = new Date('2026-06-01T12:00:00.000Z');

const event = { context: { user: { id: 'user-1' } } } as unknown as AuthenticatedEvent;

const makeCase = (overrides: Partial<GovernanceCaseDbResult> = {}): GovernanceCaseDbResult => ({
  id: 'case-1',
  workspace: 'ws-1',
  case_kind: 'test.echo',
  case_subkind: null,
  subject_type: 'entity',
  subject_id: 'entity-1',
  subject_version: null,
  status: 'open',
  outcome: null,
  policy_version: null,
  initiator_user_id: 'user-2',
  parent_case_id: null,
  self_approval_allowed: false,
  payload: {},
  created_at: now,
  due_at: null,
  completed_at: null,
  cancelled_at: null,
  reminder_windows_sent: [],
  escalated_at: null,
  ...overrides
});

const makeAssignment = (
  overrides: Partial<GovernanceAssignmentDbResult> = {}
): GovernanceAssignmentDbResult => ({
  id: 'assignment-1',
  case_id: 'case-1',
  workspace: 'ws-1',
  action: 'approve',
  target_type: 'user',
  target_user_id: 'user-1',
  target_team_id: null,
  target_team_role: null,
  target_capability: null,
  status: 'open',
  created_at: now,
  resolved_at: null,
  ...overrides
});

/** A minimal in-memory GovernanceDatabase double, reused as both `db.governance` and the
 * transaction-bound `tx.governance` since these tests don't need real transaction isolation. */
type GovernanceSnapshot = {
  cases: Map<string, GovernanceCaseDbResult>;
  assignments: Map<string, GovernanceAssignmentDbResult>;
  events: GovernanceEventDbResult[];
  decisionRequests: Map<string, string>;
  notifications: unknown[];
};

const makeGovernanceDouble = (
  caseRow: GovernanceCaseDbResult,
  assignment: GovernanceAssignmentDbResult,
  extraAssignments: GovernanceAssignmentDbResult[] = [],
  extraCases: GovernanceCaseDbResult[] = []
) => {
  const cases = new Map([caseRow, ...extraCases].map(c => [c.id, c] as const));
  const assignments = new Map([assignment, ...extraAssignments].map(a => [a.id, a] as const));
  const events: GovernanceEventDbResult[] = [];
  const decisionRequests = new Map<string, string>();
  const notifications: unknown[] = [];

  return {
    createCase: vi.fn(async (input: GovernanceCaseDbCreate) => {
      const created: GovernanceCaseDbResult = {
        ...input,
        case_subkind: input.case_subkind ?? null,
        dedupe_key: input.dedupe_key ?? null,
        status: 'open',
        outcome: null,
        reminder_windows_sent: [],
        escalated_at: null,
        completed_at: null,
        cancelled_at: null
      };
      cases.set(created.id, created);
      return created;
    }),
    createAssignment: vi.fn(async (input: GovernanceAssignmentDbCreate) => {
      const created: GovernanceAssignmentDbResult = {
        ...input,
        status: 'open',
        resolved_at: null
      };
      assignments.set(created.id, created);
      return created;
    }),
    getCase: vi.fn(async (_ws: string, id: string) => cases.get(id) ?? null),
    listCases: vi.fn(async (workspace: string, filter: GovernanceCaseListFilter = {}) =>
      [...cases.values()].filter(
        c =>
          c.workspace === workspace &&
          (!filter.caseKind || c.case_kind === filter.caseKind) &&
          (!filter.status || c.status === filter.status) &&
          (!filter.subjectType || c.subject_type === filter.subjectType) &&
          (!filter.subjectId || c.subject_id === filter.subjectId) &&
          (!filter.initiatorUserId || c.initiator_user_id === filter.initiatorUserId)
      )
    ),
    listCasesByIds: vi.fn(async (workspace: string, ids: string[]) =>
      ids.flatMap(id => {
        const c = cases.get(id);
        return c && c.workspace === workspace ? [c] : [];
      })
    ),
    listOpenAssignments: vi.fn(async (workspace: string) =>
      [...assignments.values()].filter(a => a.workspace === workspace && a.status === 'open')
    ),
    listAssignmentsForCase: vi.fn(async (caseId: string) =>
      [...assignments.values()].filter(a => a.case_id === caseId)
    ),
    listAssignments: vi.fn(async (workspace: string) =>
      [...assignments.values()].filter(a => a.workspace === workspace)
    ),
    getAssignment: vi.fn(async (id: string) => assignments.get(id) ?? null),
    completeAssignmentIfOpen: vi.fn(async (id: string, resolvedAt: Date) => {
      const existing = assignments.get(id);
      if (!existing || existing.status !== 'open') return null;
      const updated = { ...existing, status: 'completed' as const, resolved_at: resolvedAt };
      assignments.set(id, updated);
      return updated;
    }),
    supersedeOpenSiblingAssignments: vi.fn(
      async (caseId: string, action: string, decidedAssignmentId: string) =>
        [...assignments.values()]
          .filter(
            a =>
              a.case_id === caseId &&
              a.action === action &&
              a.id !== decidedAssignmentId &&
              a.status === 'open'
          )
          .map(a => a.id)
    ),
    supersedeAllOpenAssignmentsForCase: vi.fn(async (caseId: string) =>
      [...assignments.values()]
        .filter(a => a.case_id === caseId && a.status === 'open')
        .map(a => a.id)
    ),
    completeCaseIfOpen: vi.fn(async (id: string, outcome: string | null, completedAt: Date) => {
      const existing = cases.get(id);
      if (!existing || existing.status !== 'open') return null;
      const updated = {
        ...existing,
        status: 'completed' as const,
        outcome,
        completed_at: completedAt
      };
      cases.set(id, updated);
      return updated;
    }),
    appendEvent: vi.fn(async input => {
      const created: GovernanceEventDbResult = { ...input };
      events.push(created);
      return created;
    }),
    listEvents: vi.fn(async (caseId: string) => events.filter(e => e.case_id === caseId)),
    findDecisionRequest: vi.fn(async (assignmentId: string, idempotencyKey: string) => {
      const eventId = decisionRequests.get(`${assignmentId}:${idempotencyKey}`);
      return eventId ? { eventId } : null;
    }),
    recordDecisionRequest: vi.fn(
      async (assignmentId: string, idempotencyKey: string, eventId: string) => {
        decisionRequests.set(`${assignmentId}:${idempotencyKey}`, eventId);
      }
    ),
    createNotification: vi.fn(async (input: unknown) => {
      notifications.push(input);
      return input;
    }),
    // Test-only: snapshot/restore so `makeDb`'s transaction wrapper can simulate rollback.
    _snapshot: (): GovernanceSnapshot => ({
      cases: new Map(cases),
      assignments: new Map(assignments),
      events: [...events],
      decisionRequests: new Map(decisionRequests),
      notifications: [...notifications]
    }),
    _restore: (snapshot: GovernanceSnapshot) => {
      cases.clear();
      snapshot.cases.forEach((v, k) => cases.set(k, v));
      assignments.clear();
      snapshot.assignments.forEach((v, k) => assignments.set(k, v));
      events.length = 0;
      events.push(...snapshot.events);
      decisionRequests.clear();
      snapshot.decisionRequests.forEach((v, k) => decisionRequests.set(k, v));
      notifications.length = 0;
      notifications.push(...snapshot.notifications);
    },
    notifications
  };
};

const makeDb = (
  governance: ReturnType<typeof makeGovernanceDouble>,
  inAppOverrideUserIds: string[] = [],
  configRows: Array<{
    case_subkinds: string[];
    enabled: boolean;
    config: Record<string, unknown>;
  }> = [],
  webhooks: Array<{
    id: string;
    workspace: string;
    url: string;
    event_filter: { operations: string[]; schema_ids: string[] };
    hmac_secret: string;
    enabled: boolean;
    created_at: Date;
    updated_at: Date;
  }> = [],
  proposals: Record<string, { status: string }> = {}
): DatabaseAdapter =>
  ({
    catalog: {},
    governance,
    entityChange: {
      getApproval: vi.fn(async (_workspace: string, id: string) => proposals[id] ?? null)
    },
    workspace: {
      listWorkspaceMembers: vi.fn(async () => [{ user_id: 'user-1', role: 'editor' }]),
      listTeamAssignments: vi.fn(async () => [
        { team_id: 'team-1', user_id: 'user-1', role: 'team_reviewer' }
      ])
    },
    auth: {
      getUser: vi.fn(async (id: string) => ({
        id,
        display_name: id,
        is_active: true
      }))
    },
    notificationPreference: {
      listOverrides: vi.fn(async (userId: string) =>
        inAppOverrideUserIds.includes(userId)
          ? [
              {
                notification_type: 'governance-deadline-reminder',
                channel: 'in_app',
                enabled: true
              }
            ]
          : []
      )
    },
    notification: {
      createNotification: governance.createNotification,
      markReadByAssignmentIds: vi.fn(async () => 0),
      markReadByCaseIds: vi.fn(async () => 0)
    },
    notificationDelivery: {
      createDelivery: vi.fn(async input => input)
    },
    governanceCaseConfig: {
      listCaseConfigForKind: vi.fn(async () => configRows)
    },
    webhook: {
      listWebhooks: vi.fn(async () => webhooks)
    },
    jobs: {
      enqueueOneOffRun: vi.fn(async input => ({ ...input, id: 'job-1' }))
    },
    core: {
      driver: 'sqlite' as const,
      transaction: async (callback: (db: DatabaseAdapter) => Promise<unknown>) => {
        const snapshot = governance._snapshot();
        try {
          return await callback(
            makeDb(governance, inAppOverrideUserIds, configRows, webhooks, proposals)
          );
        } catch (error) {
          governance._restore(snapshot);
          throw error;
        }
      }
    }
  }) as unknown as DatabaseAdapter;

describe('governance redaction serializers', () => {
  it('applies case payload and event metadata redactors to API responses', async () => {
    const caseRow = makeCase({ payload: { secret: 'must-not-leave' } });
    const eventRow: GovernanceEventDbResult = {
      id: 'event-1',
      case_id: caseRow.id,
      workspace: caseRow.workspace,
      event_type: 'submitted',
      actor_user_id: 'user-1',
      occurred_at: now,
      previous_status: null,
      resulting_status: 'open',
      reason: null,
      metadata: { secret: 'must-not-leave' }
    };
    const registry: GovernanceRegistry = new Map([
      [
        'test.echo',
        {
          redactCasePayload: async () => ({ safe: true }),
          redactEventMetadata: async () => ({ safe: true })
        }
      ]
    ]);
    const db = makeDb(makeGovernanceDouble(caseRow, makeAssignment()));

    const apiCase = await toApiCaseForContext(db, caseRow, authCtxMock, registry);
    const apiEvent = await toApiEventForContext(db, caseRow, eventRow, authCtxMock, registry);

    expect(apiCase.payload).toEqual({ safe: true });
    expect(apiEvent.metadata).toEqual({ safe: true });
  });
});

describe('governance event dependencies', () => {
  it('uses external workflow configuration and enqueues matching webhook deliveries', async () => {
    const caseRow = makeCase();
    const assignment = makeAssignment();
    const governance = makeGovernanceDouble(caseRow, assignment);
    const db = makeDb(
      governance,
      [],
      [{ case_subkinds: [], enabled: true, config: { external: true } }],
      [
        {
          id: 'webhook-1',
          workspace: 'ws-1',
          url: 'https://example.com/governance',
          event_filter: { operations: ['governance.workflow.started'], schema_ids: [] },
          hmac_secret: 'whsec-test',
          enabled: true,
          created_at: now,
          updated_at: now
        }
      ]
    );

    const created = await createGovernanceCaseInTransaction(db, 'ws-1', 'user-1', {
      caseKind: 'test.echo',
      subjectType: 'entity',
      subjectId: 'entity-1',
      assignments: [
        {
          action: 'approve',
          target: { type: 'user', userId: 'approver-1' }
        }
      ]
    });

    expect(created.status).toBe('open');
    expect(governance.createAssignment).not.toHaveBeenCalled();
    expect(db.notification.createNotification).not.toHaveBeenCalled();
    expect(db.jobs.enqueueOneOffRun).toHaveBeenCalledWith(
      expect.objectContaining({
        job_type: 'webhook.delivery',
        payload: expect.objectContaining({
          event: expect.objectContaining({
            type: 'governance.workflow.started',
            governance: expect.objectContaining({
              case: expect.objectContaining({ external: true })
            })
          })
        })
      })
    );
  });

  it('surfaces failures from required webhook dependencies', async () => {
    const governance = makeGovernanceDouble(makeCase(), makeAssignment());
    const db = makeDb(governance);
    vi.mocked(db.webhook.listWebhooks).mockRejectedValueOnce(new Error('webhook unavailable'));

    await expect(
      createGovernanceCaseInTransaction(db, 'ws-1', 'user-1', {
        caseKind: 'test.echo',
        subjectType: 'entity',
        subjectId: 'entity-1',
        assignments: [{ action: 'approve', target: { type: 'user', userId: 'approver-1' } }]
      })
    ).rejects.toThrow('webhook unavailable');
  });
});

describe('decideGovernanceAssignment', () => {
  it('denies self-approval by default', async () => {
    const caseRow = makeCase({ initiator_user_id: 'user-1', self_approval_allowed: false });
    const assignment = makeAssignment();
    const db = makeDb(makeGovernanceDouble(caseRow, assignment));

    await expect(
      decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
        decision: 'approve',
        idempotencyKey: 'key-1'
      })
    ).rejects.toMatchObject({ status: 403 });
  });

  it('allows self-approval when the case explicitly permits it', async () => {
    const caseRow = makeCase({ initiator_user_id: 'user-1', self_approval_allowed: true });
    const assignment = makeAssignment();
    const governance = makeGovernanceDouble(caseRow, assignment);
    const db = makeDb(governance);

    const result = await decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
      decision: 'approve',
      idempotencyKey: 'key-1'
    });

    expect(result.case.status).toBe('completed');
    expect(result.case.outcome).toBe('approve');
    expect(governance.notifications).toHaveLength(1);
    expect(governance.notifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          user_id: 'user-1',
          event_type: 'approved',
          case_id: 'case-1',
          assignment_id: null
        })
      ])
    );
  });

  it('stores the actual actor and authorization path on a decision by an assigned user', async () => {
    const caseRow = makeCase();
    const assignment = makeAssignment();
    const governance = makeGovernanceDouble(caseRow, assignment);

    await decideGovernanceAssignment(makeDb(governance), 'ws-1', assignment.id, event, {
      decision: 'approve',
      idempotencyKey: 'key-1'
    });

    expect(governance.appendEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_user_id: 'user-1',
        metadata: expect.objectContaining({
          assignmentId: assignment.id,
          authorizationPath: 'assigned_user'
        })
      })
    );
  });

  it('stores the actual actor and team path on a decision by a whole-team member', async () => {
    const caseRow = makeCase();
    const assignment = makeAssignment({
      target_type: 'team',
      target_user_id: null,
      target_team_id: 'team-1'
    });
    const governance = makeGovernanceDouble(caseRow, assignment);
    const original = { ...authCtxMock };
    Object.assign(
      authCtxMock,
      buildWorkspaceAuthorizationContext({
        userId: 'user-1',
        globalRoles: [],
        workspaceRole: 'editor',
        teamAssignments: [{ teamId: 'team-1', role: 'team_reviewer' }],
        teams: [{ id: 'team-1', name: 'Team 1', type: 'team' }]
      })
    );

    try {
      await decideGovernanceAssignment(makeDb(governance), 'ws-1', assignment.id, event, {
        decision: 'approve',
        idempotencyKey: 'key-1'
      });
    } finally {
      Object.assign(authCtxMock, original);
    }

    expect(governance.appendEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_user_id: 'user-1',
        metadata: expect.objectContaining({ authorizationPath: 'team:team-1' })
      })
    );
  });

  it('rejects a decision from a nonmember of a whole-team assignment', async () => {
    const caseRow = makeCase();
    const assignment = makeAssignment({
      target_type: 'team',
      target_user_id: null,
      target_team_id: 'team-1'
    });
    const db = makeDb(makeGovernanceDouble(caseRow, assignment));

    await expect(
      decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
        decision: 'approve',
        idempotencyKey: 'key-1'
      })
    ).rejects.toMatchObject({ status: 403 });
  });

  it('rejects a decision from a user who is not eligible for the assignment', async () => {
    const caseRow = makeCase();
    const assignment = makeAssignment({ target_user_id: 'someone-else' });
    const db = makeDb(makeGovernanceDouble(caseRow, assignment));

    await expect(
      decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
        decision: 'approve',
        idempotencyKey: 'key-1'
      })
    ).rejects.toMatchObject({ status: 403 });
  });

  it('replays the original result for a duplicate request with the same idempotency key', async () => {
    const caseRow = makeCase();
    const assignment = makeAssignment();
    const governance = makeGovernanceDouble(caseRow, assignment);
    const db = makeDb(governance);

    const first = await decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
      decision: 'approve',
      idempotencyKey: 'key-1'
    });
    const second = await decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
      decision: 'approve',
      idempotencyKey: 'key-1'
    });

    expect(second.event.id).toBe(first.event.id);
    // Only the first request should have completed the assignment.
    expect(governance.completeAssignmentIfOpen).toHaveBeenCalledTimes(1);
    expect(governance.notifications).toHaveLength(2);
  });

  it('rejects a second decision with a different idempotency key once the assignment is resolved', async () => {
    const caseRow = makeCase();
    const assignment = makeAssignment();
    const db = makeDb(makeGovernanceDouble(caseRow, assignment));

    await decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
      decision: 'approve',
      idempotencyKey: 'key-1'
    });

    await expect(
      decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
        decision: 'approve',
        idempotencyKey: 'key-2'
      })
    ).rejects.toMatchObject({ status: 409 });
  });

  it('rolls back the decision when the synchronous domain effect throws', async () => {
    const caseRow = makeCase();
    const assignment = makeAssignment();
    const governance = makeGovernanceDouble(caseRow, assignment);
    const db = makeDb(governance);
    const registry: GovernanceRegistry = new Map([
      [
        'test.echo',
        {
          applyDomainEffect: vi.fn(async () => {
            throw new Error('boom');
          })
        }
      ]
    ]);

    await expect(
      decideGovernanceAssignment(
        db,
        'ws-1',
        assignment.id,
        event,
        { decision: 'approve', idempotencyKey: 'key-1' },
        registry
      )
    ).rejects.toThrow('boom');

    // makeDb's transaction wrapper simulates rollback on throw: the assignment must be open
    // again and no decision request should have been recorded, so a retry can succeed cleanly
    // instead of being treated as an idempotent replay of a decision that never really happened.
    expect((await governance.getAssignment(assignment.id))?.status).toBe('open');
    expect(await governance.findDecisionRequest(assignment.id, 'key-1')).toBeNull();

    const retryRegistry: GovernanceRegistry = new Map([['test.echo', {}]]);
    const retried = await decideGovernanceAssignment(
      db,
      'ws-1',
      assignment.id,
      event,
      { decision: 'approve', idempotencyKey: 'key-2' },
      retryRegistry
    );
    expect(retried.case.status).toBe('completed');
  });

  it('rolls back the decision when synchronous in-app notification creation fails', async () => {
    const caseRow = makeCase();
    const assignment = makeAssignment();
    const governance = makeGovernanceDouble(caseRow, assignment);
    governance.createNotification.mockRejectedValueOnce(new Error('notification failed'));
    const db = makeDb(governance);

    await expect(
      decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
        decision: 'approve',
        idempotencyKey: 'key-1'
      })
    ).rejects.toThrow('notification failed');

    expect((await governance.getAssignment(assignment.id))?.status).toBe('open');
    expect(await governance.listEvents(caseRow.id)).toEqual([]);
    expect(governance.notifications).toEqual([]);
  });

  describe('request_changes decisions', () => {
    it('rejects a request_changes decision without a reason', async () => {
      const caseRow = makeCase();
      const assignment = makeAssignment();
      const db = makeDb(makeGovernanceDouble(caseRow, assignment));

      await expect(
        decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
          decision: 'request_changes',
          idempotencyKey: 'key-1'
        })
      ).rejects.toMatchObject({ status: 400 });
    });

    it('rejects a request_changes decision with a blank reason', async () => {
      const caseRow = makeCase();
      const assignment = makeAssignment();
      const db = makeDb(makeGovernanceDouble(caseRow, assignment));

      await expect(
        decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
          decision: 'request_changes',
          reason: '   ',
          idempotencyKey: 'key-1'
        })
      ).rejects.toMatchObject({ status: 400 });
    });

    it('records the reason on the event and completes the case when a reason is provided', async () => {
      const caseRow = makeCase();
      const assignment = makeAssignment();
      const db = makeDb(makeGovernanceDouble(caseRow, assignment));

      const result = await decideGovernanceAssignment(db, 'ws-1', assignment.id, event, {
        decision: 'request_changes',
        reason: 'Please fix the description',
        idempotencyKey: 'key-1'
      });

      expect(result.case.status).toBe('completed');
      expect(result.case.outcome).toBe('request_changes');
      expect(result.event.eventType).toBe('changes_requested');
      expect(result.event.reason).toBe('Please fix the description');
    });
  });

  describe('independent assignments (#1718 group acknowledgement)', () => {
    const registryWithIndependentAck: GovernanceRegistry = new Map([
      ['test.echo', { independentAssignmentActions: new Set(['acknowledge']) }]
    ]);

    it('completes the assignment without completing the case or superseding siblings', async () => {
      const caseRow = makeCase();
      const assignmentA = makeAssignment({
        id: 'assignment-a',
        action: 'acknowledge',
        target_user_id: 'user-1'
      });
      const governance = makeGovernanceDouble(caseRow, assignmentA);
      const db = makeDb(governance);

      const result = await decideGovernanceAssignment(
        db,
        'ws-1',
        assignmentA.id,
        event,
        { decision: 'acknowledge', idempotencyKey: 'key-1' },
        registryWithIndependentAck
      );

      expect(result.case.status).toBe('open');
      expect((await governance.getAssignment(assignmentA.id))?.status).toBe('completed');
      expect(governance.supersedeOpenSiblingAssignments).not.toHaveBeenCalled();
      expect(governance.supersedeAllOpenAssignmentsForCase).not.toHaveBeenCalled();
    });

    it('leaves a sibling independent assignment open and decidable after another is decided', async () => {
      const caseRow = makeCase();
      const assignmentA = makeAssignment({
        id: 'assignment-a',
        action: 'acknowledge',
        target_user_id: 'user-1'
      });
      const assignmentB = makeAssignment({
        id: 'assignment-b',
        action: 'acknowledge',
        target_user_id: 'user-3'
      });
      const governance = makeGovernanceDouble(caseRow, assignmentA, [assignmentB]);
      const db = makeDb(governance);

      await decideGovernanceAssignment(
        db,
        'ws-1',
        assignmentA.id,
        { context: { user: { id: 'user-1' } } } as unknown as AuthenticatedEvent,
        { decision: 'acknowledge', idempotencyKey: 'key-1' },
        registryWithIndependentAck
      );

      const second = await decideGovernanceAssignment(
        db,
        'ws-1',
        assignmentB.id,
        { context: { user: { id: 'user-3' } } } as unknown as AuthenticatedEvent,
        { decision: 'acknowledge', idempotencyKey: 'key-2' },
        registryWithIndependentAck
      );

      expect(second.case.status).toBe('open');
    });
  });
});

describe('listMyGovernanceAssignments', () => {
  it('collapses multiple non-independent assignments for the same case and action into one task', async () => {
    const caseRow = makeCase();
    const teamPathAssignment = makeAssignment({
      id: 'assignment-team-path',
      action: 'approve',
      target_type: 'user',
      target_user_id: 'user-1'
    });
    const capabilityPathAssignment = makeAssignment({
      id: 'assignment-capability-path',
      action: 'approve',
      target_type: 'user',
      target_user_id: 'user-1'
    });
    const db = makeDb(
      makeGovernanceDouble(caseRow, teamPathAssignment, [capabilityPathAssignment])
    );

    const tasks = await listMyGovernanceAssignments(db, 'ws-1', event, { state: 'open' });

    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.case.id).toBe(caseRow.id);
  });

  it('does not collapse assignments belonging to different cases', async () => {
    const caseA = makeCase({ id: 'case-a' });
    const caseB = makeCase({ id: 'case-b' });
    const assignmentA = makeAssignment({ id: 'assignment-a', case_id: 'case-a' });
    const assignmentB = makeAssignment({ id: 'assignment-b', case_id: 'case-b' });
    const db = makeDb(makeGovernanceDouble(caseA, assignmentA, [assignmentB], [caseB]));

    const tasks = await listMyGovernanceAssignments(db, 'ws-1', event, { state: 'open' });

    expect(tasks.map(t => t.case.id).sort()).toEqual(['case-a', 'case-b']);
  });

  it('fetches cases for sibling assignments in one batch and the count agrees with the list', async () => {
    const caseA = makeCase({ id: 'case-a' });
    const caseB = makeCase({ id: 'case-b' });
    const governance = makeGovernanceDouble(
      caseA,
      makeAssignment({ id: 'a1', case_id: 'case-a' }),
      [
        makeAssignment({ id: 'a2', case_id: 'case-a' }),
        makeAssignment({ id: 'a3', case_id: 'case-a' }),
        makeAssignment({ id: 'b1', case_id: 'case-b' })
      ],
      [caseB]
    );
    const db = makeDb(governance);

    const tasks = await listMyGovernanceAssignments(db, 'ws-1', event, { state: 'open' });
    const { count } = await countMyGovernanceAssignments(db, 'ws-1', event);

    expect(governance.getCase).not.toHaveBeenCalled();
    expect(governance.listCasesByIds).toHaveBeenCalledTimes(2);
    expect(governance.listCasesByIds.mock.calls[0]?.[1]).toEqual(['case-a', 'case-b']);
    expect(tasks).toHaveLength(2);
    expect(count).toBe(tasks.length);
  });

  it('does not fetch cases for resolved assignments when no state is given', async () => {
    const caseRow = makeCase({ id: 'case-a' });
    const governance = makeGovernanceDouble(
      caseRow,
      makeAssignment({ id: 'a1', case_id: 'case-a', status: 'completed' })
    );
    const db = makeDb(governance);

    const tasks = await listMyGovernanceAssignments(db, 'ws-1', event, {});

    expect(tasks).toHaveLength(0);
    expect(governance.listCasesByIds).toHaveBeenCalledWith('ws-1', []);
  });

  it('uses the completed case state when an assignment is still open', async () => {
    const caseRow = makeCase({ status: 'completed', outcome: 'approve' });
    const assignment = makeAssignment({ status: 'open' });
    const db = makeDb(makeGovernanceDouble(caseRow, assignment));

    const openTasks = await listMyGovernanceAssignments(db, 'ws-1', event, { state: 'open' });
    const completedTasks = await listMyGovernanceAssignments(db, 'ws-1', event, {
      state: 'completed'
    });

    expect(openTasks).toHaveLength(0);
    expect(completedTasks).toHaveLength(1);
    expect(completedTasks[0]).toMatchObject({
      assignment: { status: 'open' },
      requiresAction: false
    });
  });
});

describe('listMySubmittedGovernanceCases', () => {
  it('only returns cases initiated by the current user', async () => {
    const own = makeCase({ id: 'case-own', initiator_user_id: 'user-1' });
    const other = makeCase({ id: 'case-other', initiator_user_id: 'user-2' });
    const assignment = makeAssignment({ case_id: 'case-own' });
    const db = makeDb(makeGovernanceDouble(own, assignment, [], [other]));

    const result = await listMySubmittedGovernanceCases(db, 'ws-1', event, {});

    expect(result.map(s => s.case.id)).toEqual(['case-own']);
  });

  it('includes only still-open assignments as the waiting state', async () => {
    const caseRow = makeCase({ initiator_user_id: 'user-1' });
    const openAssignment = makeAssignment({ id: 'assignment-open', status: 'open' });
    const resolvedAssignment = makeAssignment({
      id: 'assignment-resolved',
      status: 'completed',
      resolved_at: now
    });
    const db = makeDb(makeGovernanceDouble(caseRow, openAssignment, [resolvedAssignment]));

    const [submission] = await listMySubmittedGovernanceCases(db, 'ws-1', event, {});

    expect(submission?.openAssignments.map(a => a.id)).toEqual(['assignment-open']);
  });

  it('filters by caseKind and status', async () => {
    const matching = makeCase({
      id: 'case-match',
      initiator_user_id: 'user-1',
      case_kind: 'entity.change-case',
      status: 'open'
    });
    const wrongKind = makeCase({
      id: 'case-wrong-kind',
      initiator_user_id: 'user-1',
      case_kind: 'test.echo',
      status: 'open'
    });
    const wrongStatus = makeCase({
      id: 'case-wrong-status',
      initiator_user_id: 'user-1',
      case_kind: 'entity.change-case',
      status: 'completed'
    });
    const assignment = makeAssignment({ case_id: 'case-match' });
    const db = makeDb(makeGovernanceDouble(matching, assignment, [], [wrongKind, wrongStatus]));

    const result = await listMySubmittedGovernanceCases(db, 'ws-1', event, {
      caseKind: 'entity.change-case',
      status: 'open'
    });

    expect(result.map(s => s.case.id)).toEqual(['case-match']);
  });

  it('returns cases the user initiated even when self-approval is not allowed', async () => {
    const caseRow = makeCase({ initiator_user_id: 'user-1', self_approval_allowed: false });
    const assignment = makeAssignment({ target_user_id: 'someone-else' });
    const db = makeDb(makeGovernanceDouble(caseRow, assignment));

    const result = await listMySubmittedGovernanceCases(db, 'ws-1', event, {});

    expect(result).toHaveLength(1);
  });
});

describe('countMySubmittedGovernanceCases', () => {
  it('counts needs-attention submissions and excludes withdrawn entity change proposals', async () => {
    const open = makeCase({ id: 'case-open', initiator_user_id: 'user-1' });
    const requestChanges = makeCase({
      id: 'case-request-changes',
      initiator_user_id: 'user-1',
      status: 'completed',
      outcome: 'request_changes'
    });
    const withdrawn = makeCase({
      id: 'case-withdrawn-proposal',
      case_kind: 'entity.change-case',
      initiator_user_id: 'user-1',
      status: 'completed',
      outcome: 'request_changes',
      payload: { proposalId: 'proposal-withdrawn' }
    });
    const completed = makeCase({
      id: 'case-completed',
      initiator_user_id: 'user-1',
      status: 'completed',
      outcome: 'approve'
    });
    const cancelled = makeCase({
      id: 'case-cancelled',
      initiator_user_id: 'user-1',
      status: 'cancelled'
    });
    const otherUser = makeCase({ id: 'case-other-user', initiator_user_id: 'user-2' });
    const db = makeDb(
      makeGovernanceDouble(
        open,
        makeAssignment({ case_id: open.id }),
        [],
        [requestChanges, withdrawn, completed, cancelled, otherUser]
      ),
      [],
      [],
      [],
      { 'proposal-withdrawn': { status: 'withdrawn' } }
    );

    const result = await countMySubmittedGovernanceCases(db, 'ws-1', event);

    expect(result).toEqual({ count: 2 });
    expect(db.entityChange.getApproval).toHaveBeenCalledWith('ws-1', 'proposal-withdrawn');
  });
});

describe('sendGovernanceCaseReminder', () => {
  it('denies a non-initiator, even if they are eligible for the open assignment', async () => {
    const caseRow = makeCase({ initiator_user_id: 'user-2' });
    const assignment = makeAssignment({ target_user_id: 'user-1' });
    const db = makeDb(makeGovernanceDouble(caseRow, assignment));

    await expect(sendGovernanceCaseReminder(db, 'ws-1', caseRow.id, event)).rejects.toMatchObject({
      status: 403
    });
  });

  it('rejects reminders for cases that are not open', async () => {
    const caseRow = makeCase({ initiator_user_id: 'user-1', status: 'completed' });
    const assignment = makeAssignment({ target_user_id: 'user-1', status: 'completed' });
    const db = makeDb(makeGovernanceDouble(caseRow, assignment));

    await expect(sendGovernanceCaseReminder(db, 'ws-1', caseRow.id, event)).rejects.toMatchObject({
      status: 409
    });
  });

  it('rejects reminders when nothing is outstanding', async () => {
    const caseRow = makeCase({ initiator_user_id: 'user-1' });
    const assignment = makeAssignment({ status: 'completed', resolved_at: now });
    const db = makeDb(makeGovernanceDouble(caseRow, assignment));

    await expect(sendGovernanceCaseReminder(db, 'ws-1', caseRow.id, event)).rejects.toMatchObject({
      status: 409
    });
  });

  it('rate-limits repeated manual reminders on the same case', async () => {
    // The workspace's fakeTimers config deliberately excludes Date (see vitest.config.ts), so
    // the cooldown window is anchored to the real wall clock here rather than mocked time.
    const caseRow = makeCase({ initiator_user_id: 'user-1' });
    const assignment = makeAssignment({ target_user_id: 'user-3', status: 'open' });
    const governance = makeGovernanceDouble(caseRow, assignment);
    await governance.appendEvent({
      id: 'reminder-existing',
      case_id: caseRow.id,
      workspace: 'ws-1',
      event_type: 'reminder_sent',
      actor_user_id: 'user-1',
      occurred_at: new Date(Date.now() - 60 * 1000),
      previous_status: 'open',
      resulting_status: 'open',
      reason: null,
      metadata: { trigger: 'manual', actor_user_id: 'user-1' }
    });
    const db = makeDb(governance);

    await expect(sendGovernanceCaseReminder(db, 'ws-1', caseRow.id, event)).rejects.toMatchObject({
      status: 429
    });
  });

  it('records a reminder_sent event and only notifies recipients of open assignments', async () => {
    const caseRow = makeCase({ initiator_user_id: 'user-1' });
    const openAssignment = makeAssignment({
      id: 'assignment-open',
      target_user_id: 'user-3',
      status: 'open'
    });
    const resolvedAssignment = makeAssignment({
      id: 'assignment-resolved',
      target_user_id: 'user-4',
      status: 'completed',
      resolved_at: now
    });
    const governance = makeGovernanceDouble(caseRow, openAssignment, [resolvedAssignment]);
    const db = makeDb(governance, ['user-3', 'user-4']);

    const result = await sendGovernanceCaseReminder(db, 'ws-1', caseRow.id, event);

    expect(result.event.eventType).toBe('reminder_sent');
    expect(result.event.metadata).toEqual({ trigger: 'manual', actor_user_id: 'user-1' });
    const notifiedUserIds = (governance.notifications as Array<{ user_id: string }>).map(
      notification => notification.user_id
    );
    expect(notifiedUserIds).toEqual(['user-3']);
  });
});
