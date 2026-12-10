import { describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../db/database';
import type { AssessmentDbResult } from './db/projectDatabase';
import type { GovernanceCaseDbResult } from '../governance/db/governanceDatabase';
import {
  ASSESSMENT_RECURRENCE_JOB_TYPE,
  cancelPendingAssessmentOccurrence,
  createAssessmentRecurrenceJobHandler,
  getAssessmentRecurrenceStatus,
  resumeAssessmentRecurrence,
  scheduleNextAssessmentOccurrence
} from './assessmentRecurrenceJob';

vi.mock('../audit/db/auditLogging', () => ({
  logAudit: vi.fn(async () => {}),
  extractEntityFields: (o: Record<string, unknown>) => o,
  computeChanges: () => ({})
}));

vi.mock('../governance/governanceNotifications', () => ({
  createGovernanceInAppNotifications: vi.fn(async () => {})
}));

const now = new Date('2026-06-01T12:00:00.000Z');

const baseRow = (overrides: Partial<AssessmentDbResult> = {}): AssessmentDbResult => ({
  id: 'assessment-1',
  workspace: 'ws-1',
  project_id: 'project-1',
  name: 'Quarterly attestation',
  description: '',
  status: 'open',
  mode: 'confirm',
  scope: [],
  scope_conditions: [],
  assigned_team_ids: ['team-a'],
  due_at: null,
  recurrence: { type: 'weekly', intervalWeeks: 1 },
  response_window_days: 7,
  current_occurrence: 1,
  pending_occurrence_job_run_id: null,
  next_occurrence_at: null,
  fields: [],
  groups: [],
  created_at: now,
  updated_at: now,
  ...overrides
});

const makeDb = (row: AssessmentDbResult) => {
  let stored = row;
  const governance = {
    createCase: vi.fn(async (input: Record<string, unknown>) => ({
      ...input,
      status: 'open'
    })) as unknown as (input: unknown) => Promise<GovernanceCaseDbResult>,
    createAssignment: vi.fn(async (input: unknown) => input),
    appendEvent: vi.fn(async (input: unknown) => input),
    listCases: vi.fn(async () => [] as GovernanceCaseDbResult[]),
    completeCaseIfOpen: vi.fn(async (id: string) => ({ id, status: 'completed' })) as unknown as (
      id: string,
      outcome: string | null,
      at: Date
    ) => Promise<GovernanceCaseDbResult | null>,
    supersedeAllOpenAssignmentsForCase: vi.fn(async () => [] as string[])
  };
  const jobs = {
    enqueueOneOffRun: vi.fn(async (input: Record<string, unknown>) => ({
      ...input,
      id: 'run-1'
    })),
    cancelQueuedRun: vi.fn(async () => null),
    getRun: vi.fn(async (_id: string) => null as { status: string } | null)
  };
  const assessments = {
    getAssessmentById: vi.fn(async () => stored),
    consumePendingOccurrenceJobRun: vi.fn(
      async (_workspace: string, _id: string, expectedJobRunId: string) => {
        if (stored.status !== 'open' || stored.pending_occurrence_job_run_id !== expectedJobRunId) {
          return null;
        }
        stored = { ...stored, pending_occurrence_job_run_id: null };
        return stored;
      }
    ),
    updateAssessment: vi.fn(
      async (_ws: string, _pid: string, _id: string, patch: Partial<AssessmentDbResult>) => {
        stored = { ...stored, ...patch };
        return stored;
      }
    )
  };
  const cycles: Record<string, unknown>[] = [];
  const assessmentCycles = {
    getAssessmentCycle: vi.fn(async () => null),
    insertAssessmentCycleIfAbsent: vi.fn(async (input: Record<string, unknown>) => {
      if (!cycles.some(c => c['occurrence'] === input['occurrence'])) cycles.push(input);
    })
  };
  const db = {
    project: {
      assessments: {
        ...assessments
      },
      assessmentCycles
    },
    catalog: {
      listEntitiesPaginated: vi.fn(async () => [])
    },
    workspace: {
      listTeams: vi.fn(async () => [{ id: 'team-a' }])
    },
    governance,
    notification: {
      markReadByAssignmentIds: vi.fn(async () => {}),
      markReadByCaseIds: vi.fn(async () => {})
    },
    governanceCaseConfig: {
      listCaseConfigForKind: vi.fn(async () => [])
    },
    webhook: {
      listWebhooks: vi.fn(async () => [])
    },
    jobs,
    core: {
      transaction: vi.fn((fn: (tx: DatabaseAdapter) => Promise<unknown>) =>
        fn(db as unknown as DatabaseAdapter)
      )
    }
  };
  return {
    db: db as unknown as DatabaseAdapter,
    jobs,
    governance,
    assessments,
    assessmentCycles,
    cycles,
    getStored: () => stored
  };
};

describe('scheduleNextAssessmentOccurrence', () => {
  it('does nothing for a non-recurring assessment', async () => {
    const row = baseRow({ recurrence: { type: 'none' } });
    const { db, jobs } = makeDb(row);

    const result = await scheduleNextAssessmentOccurrence(db, 'ws-1', row, now);

    expect(result).toBe(row);
    expect(jobs.enqueueOneOffRun).not.toHaveBeenCalled();
  });

  it('enqueues a one-off job at the next occurrence and stores its run id', async () => {
    const row = baseRow();
    const { db, jobs } = makeDb(row);

    const result = await scheduleNextAssessmentOccurrence(db, 'ws-1', row, now);

    expect(jobs.enqueueOneOffRun).toHaveBeenCalledWith(
      expect.objectContaining({
        job_type: ASSESSMENT_RECURRENCE_JOB_TYPE,
        payload: { assessmentId: 'assessment-1' },
        planned_at: new Date('2026-06-08T12:00:00.000Z')
      })
    );
    expect(result.pending_occurrence_job_run_id).toBe('run-1');
    expect(result.next_occurrence_at).toEqual(new Date('2026-06-08T12:00:00.000Z'));
  });

  it('preserves groups when scheduling the next occurrence', async () => {
    const row = baseRow({ groups: [{ id: 'g1', name: 'Basics' }] });
    const { db } = makeDb(row);

    const result = await scheduleNextAssessmentOccurrence(db, 'ws-1', row, now);

    expect(result.groups).toEqual([{ id: 'g1', name: 'Basics' }]);
  });

  it('preserves the assessment type when scheduling the next occurrence', async () => {
    const row = baseRow({ assessment_type_id: 'type-1' });
    const { db, assessments } = makeDb(row);

    await scheduleNextAssessmentOccurrence(db, 'ws-1', row, now);

    expect(assessments.updateAssessment.mock.calls[0]![3]).toEqual(
      expect.objectContaining({ assessment_type_id: 'type-1' })
    );
  });
});

describe('cancelPendingAssessmentOccurrence', () => {
  it('does nothing when there is no pending job', async () => {
    const row = baseRow({ pending_occurrence_job_run_id: null });
    const { db, jobs } = makeDb(row);

    const result = await cancelPendingAssessmentOccurrence(db, 'ws-1', row, now);

    expect(result).toBe(row);
    expect(jobs.cancelQueuedRun).not.toHaveBeenCalled();
  });

  it('cancels the queued run and clears the pending fields', async () => {
    const row = baseRow({ pending_occurrence_job_run_id: 'run-1', next_occurrence_at: now });
    const { db, jobs } = makeDb(row);

    const result = await cancelPendingAssessmentOccurrence(db, 'ws-1', row, now);

    expect(jobs.cancelQueuedRun).toHaveBeenCalledWith('ws-1', 'run-1', now);
    expect(result.pending_occurrence_job_run_id).toBeNull();
    expect(result.next_occurrence_at).toBeNull();
  });

  it('preserves the assessment type when cancelling', async () => {
    const row = baseRow({ assessment_type_id: 'type-1', pending_occurrence_job_run_id: 'run-1' });
    const { db, assessments } = makeDb(row);

    await cancelPendingAssessmentOccurrence(db, 'ws-1', row, now);

    expect(assessments.updateAssessment.mock.calls[0]![3]).toEqual(
      expect.objectContaining({ assessment_type_id: 'type-1' })
    );
  });
});

describe('getAssessmentRecurrenceStatus', () => {
  it('is none when not open or not recurring', async () => {
    const { db } = makeDb(baseRow());
    expect(await getAssessmentRecurrenceStatus(db, baseRow({ status: 'closed' }))).toBe('none');
    expect(await getAssessmentRecurrenceStatus(db, baseRow({ recurrence: { type: 'none' } }))).toBe(
      'none'
    );
  });

  it('is stalled without a pending run', async () => {
    const { db } = makeDb(baseRow());
    expect(await getAssessmentRecurrenceStatus(db, baseRow())).toBe('stalled');
  });

  it.each([
    ['queued', 'active'],
    ['running', 'active'],
    ['cancelled', 'stalled'],
    ['failed', 'stalled']
  ])('maps a %s run to %s', async (runStatus, expected) => {
    const row = baseRow({ pending_occurrence_job_run_id: 'run-9' });
    const { db, jobs } = makeDb(row);
    jobs.getRun.mockResolvedValue({ status: runStatus });
    expect(await getAssessmentRecurrenceStatus(db, row)).toBe(expected);
  });

  it('is stalled when the run is missing', async () => {
    const row = baseRow({ pending_occurrence_job_run_id: 'run-9' });
    const { db } = makeDb(row);
    expect(await getAssessmentRecurrenceStatus(db, row)).toBe('stalled');
  });
});

describe('resumeAssessmentRecurrence', () => {
  it('returns null and enqueues nothing when recurrence is active', async () => {
    const row = baseRow({ pending_occurrence_job_run_id: 'run-9' });
    const { db, jobs } = makeDb(row);
    jobs.getRun.mockResolvedValue({ status: 'queued' });

    expect(await resumeAssessmentRecurrence(db, 'ws-1', row, now)).toBeNull();
    expect(jobs.enqueueOneOffRun).not.toHaveBeenCalled();
  });

  it('enqueues a successor for a cancelled run and stores its id', async () => {
    const row = baseRow({ pending_occurrence_job_run_id: 'run-9' });
    const { db, jobs } = makeDb(row);
    jobs.getRun.mockResolvedValue({ status: 'cancelled' });

    const result = await resumeAssessmentRecurrence(db, 'ws-1', row, now);

    expect(jobs.enqueueOneOffRun).toHaveBeenCalledTimes(1);
    expect(result?.pending_occurrence_job_run_id).toBe('run-1');
  });

  it('runs an overdue occurrence immediately after retry exhaustion', async () => {
    const row = baseRow({
      pending_occurrence_job_run_id: 'run-9',
      next_occurrence_at: new Date('2026-05-30T12:00:00.000Z')
    });
    const { db, jobs } = makeDb(row);
    jobs.getRun.mockResolvedValue({ status: 'failed' });

    const result = await resumeAssessmentRecurrence(db, 'ws-1', row, now);

    expect(result?.next_occurrence_at).toEqual(now);
  });

  it('only creates one successor when resumed twice in sequence', async () => {
    const row = baseRow({ pending_occurrence_job_run_id: 'run-9' });
    const { db, jobs, getStored } = makeDb(row);
    jobs.getRun.mockImplementation(async (id: string) => ({
      status: id === 'run-9' ? 'failed' : 'queued'
    }));

    await resumeAssessmentRecurrence(db, 'ws-1', row, now);
    const second = await resumeAssessmentRecurrence(db, 'ws-1', getStored(), now);

    expect(second).toBeNull();
    expect(jobs.enqueueOneOffRun).toHaveBeenCalledTimes(1);
  });
});

describe('createAssessmentRecurrenceJobHandler', () => {
  it('skips when the assessment is no longer open', async () => {
    const row = baseRow({ status: 'closed' });
    const { db, governance } = makeDb(row);
    const handler = createAssessmentRecurrenceJobHandler(db);

    const result = await handler({
      jobId: 'job-1',
      workspace: 'ws-1',
      payload: { assessmentId: 'assessment-1' },
      signal: new AbortController().signal
    });

    expect(result).toEqual({ skipped: true });
    expect(governance.createCase).not.toHaveBeenCalled();
  });

  it('skips stale or replaced job runs without side effects', async () => {
    const row = baseRow({ pending_occurrence_job_run_id: 'run-current' });
    const { db, jobs, governance, assessments, getStored } = makeDb(row);
    const handler = createAssessmentRecurrenceJobHandler(db);

    const result = await handler({
      jobId: 'run-stale',
      workspace: 'ws-1',
      payload: { assessmentId: 'assessment-1' },
      signal: new AbortController().signal
    });

    expect(result).toEqual({ skipped: true });
    expect(getStored()).toEqual(row);
    expect(assessments.updateAssessment).not.toHaveBeenCalled();
    expect(governance.createCase).not.toHaveBeenCalled();
    expect(jobs.enqueueOneOffRun).not.toHaveBeenCalled();
  });

  it('closes the current cycle, bumps the occurrence, reopens governance, and reschedules', async () => {
    const row = baseRow({ pending_occurrence_job_run_id: 'run-0' });
    const { db, governance, getStored } = makeDb(row);
    const handler = createAssessmentRecurrenceJobHandler(db);

    const before = Date.now();
    const result = await handler({
      jobId: 'run-0',
      workspace: 'ws-1',
      payload: { assessmentId: 'assessment-1' },
      signal: new AbortController().signal
    });

    expect(governance.createCase).toHaveBeenCalledWith(
      expect.objectContaining({ subject_id: 'assessment-1' })
    );
    const stored = getStored();
    expect(stored.current_occurrence).toBe(2);
    const dayMs = 24 * 60 * 60 * 1000;
    expect(stored.due_at!.getTime()).toBeGreaterThanOrEqual(before + 7 * dayMs);
    expect(stored.due_at!.getTime()).toBeLessThanOrEqual(Date.now() + 7 * dayMs);
    expect(stored.pending_occurrence_job_run_id).toBe('run-1');
    expect(result).toMatchObject({ assessmentId: 'assessment-1', occurrence: 2 });
  });

  it('records the definition of the ended cycle on rollover', async () => {
    const row = baseRow({ pending_occurrence_job_run_id: 'run-0' });
    const { db, cycles } = makeDb(row);
    const handler = createAssessmentRecurrenceJobHandler(db);

    await handler({
      jobId: 'run-0',
      workspace: 'ws-1',
      payload: { assessmentId: 'assessment-1' },
      signal: new AbortController().signal
    });

    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toMatchObject({
      assessment_id: 'assessment-1',
      occurrence: 1,
      fields: row.fields,
      mode: row.mode,
      scope: row.scope
    });
  });

  it('preserves the assessment type across a rollover', async () => {
    const row = baseRow({ assessment_type_id: 'type-1', pending_occurrence_job_run_id: 'run-0' });
    const { db, assessments } = makeDb(row);
    const handler = createAssessmentRecurrenceJobHandler(db);

    await handler({
      jobId: 'run-0',
      workspace: 'ws-1',
      payload: { assessmentId: 'assessment-1' },
      signal: new AbortController().signal
    });

    expect(assessments.updateAssessment).toHaveBeenCalled();
    for (const call of assessments.updateAssessment.mock.calls) {
      expect(call[3]).toEqual(expect.objectContaining({ assessment_type_id: 'type-1' }));
    }
  });

  it('does not advance twice when a completed run is replayed', async () => {
    const row = baseRow({ pending_occurrence_job_run_id: 'run-0' });
    const { db, jobs, getStored } = makeDb(row);
    const handler = createAssessmentRecurrenceJobHandler(db);

    const context = {
      jobId: 'run-0',
      workspace: 'ws-1',
      payload: { assessmentId: 'assessment-1' },
      signal: new AbortController().signal
    };

    const first = await handler(context);
    const replay = await handler(context);

    expect(first).toMatchObject({ assessmentId: 'assessment-1', occurrence: 2 });
    expect(replay).toEqual({ skipped: true });
    expect(getStored().current_occurrence).toBe(2);
    expect(getStored().pending_occurrence_job_run_id).toBe('run-1');
    expect(jobs.enqueueOneOffRun).toHaveBeenCalledTimes(1);
  });

  it('throws for a payload missing assessmentId', async () => {
    const row = baseRow();
    const { db } = makeDb(row);
    const handler = createAssessmentRecurrenceJobHandler(db);

    await expect(
      handler({
        jobId: 'job-1',
        workspace: 'ws-1',
        payload: {},
        signal: new AbortController().signal
      })
    ).rejects.toThrow(/invalid payload/);
  });
});
