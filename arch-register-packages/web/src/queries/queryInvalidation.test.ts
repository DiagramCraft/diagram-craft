import { describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { AssessmentField } from '@arch-register/api-types/assessmentContract';
import type { DiagramEntityFile } from '@arch-register/api-types/projectEntityContract';
import { createQueryClient } from '../lib/queryClient';
import {
  assessmentResponseKeys,
  restoreAssessmentResponseCache,
  updateAssessmentResponseCache
} from './assessments';
import {
  contentScopeKey,
  contentScopeQuery,
  invalidateContentScope,
  refreshDiagramFileCaches
} from './content';
import { auditKeys } from './audit';
import {
  changeCaseQuery,
  changeCasesByEntityQuery,
  changeCasesByProjectQuery,
  changeCasesByRelationQuery,
  invalidateChangeCaseQueries
} from './changeCases';
import { entityTimelineBatchQuery } from './entityTimeline';
import { invalidateMilestoneQueries, milestonesQuery } from './milestones';
import type { ChangeCase } from '@arch-register/api-types/changeCaseContract';
import type { Milestone } from '@arch-register/api-types/milestoneContract';
import { buildTimelineMarkers } from '../sections/projects/entities/changeCaseTimelineMarkers';
import {
  flattenChangeCaseMembers,
  toMilestonesById
} from '../sections/entities/components/snapshotDisplay';
import {
  entityVersionKeys,
  invalidateEntityVersionBatchQueries,
  invalidateEntityVersionQueries
} from './entityVersions';
import { dashboardKeys } from './dashboard';
import { definitionImportKeys, invalidateDefinitionImportQueries } from './definitionImports';
import {
  entityKeys,
  entityTimelineMarkersQuery,
  hydratedEntitiesBySchemaQuery,
  invalidateDeletedEntity,
  invalidateEntityQueries
} from './entities';
import {
  invalidateJobRunQueries,
  invalidateJobScheduleQueries,
  jobKeys,
  invalidateJobQueries
} from './jobs';
import {
  governanceKeys,
  governanceSubmissionCountQuery,
  invalidateGovernanceQueries
} from './governance';
import {
  addPinnedEntityToCache,
  invalidateNotificationQueries,
  notificationKeys,
  removePinnedEntityFromCache,
  restorePinnedEntitiesCache
} from './notifications';
import { documentKeys, documentTypesQuery } from './documents';
import {
  entityDiagramFilesQuery,
  entityProjectsQuery,
  invalidateDeletedProject,
  invalidateProjectUpdateQueries,
  projectEntitiesQuery
} from './projects';
import { fieldGroupKeys } from './fieldGroups';
import { relationSchemaKeys } from './relationSchemas';
import {
  invalidateTemplateStatus,
  projectTemplatesQuery,
  templateKeys,
  workspaceTemplatesQuery
} from './templates';
import { enumKeys, invalidateDeletedEnum } from './enums';
import { invalidateDeletedSchema } from './schemas';
import { schemaKeys } from './schemaKeys';
import { invalidateSavedViewQueries, viewKeys } from './views';
import { refreshTeamQueriesAfterReplace, workspaceConfigKeys } from './workspaceConfig';

const queryClientSpy = () => {
  const invalidateQueries = vi.fn().mockResolvedValue(undefined);
  const removeQueries = vi.fn();
  return {
    client: { invalidateQueries, removeQueries } as unknown as QueryClient,
    invalidateQueries,
    removeQueries
  };
};

describe('domain query definitions', () => {
  it('uses the same typed template keys in query options and invalidation prefixes', () => {
    expect(projectTemplatesQuery('ws-1', 'project-1').queryKey).toEqual(
      templateKeys.project('ws-1', 'project-1')
    );
    expect(workspaceTemplatesQuery('ws-1').queryKey).toEqual(templateKeys.workspace('ws-1'));
    expect(templateKeys.projectWorkspace('ws-1')).toEqual(['project-templates', 'ws-1']);
    expect(jobKeys.runs('ws-1', { status: 'running' }).slice(0, 3)).toEqual(
      jobKeys.runsWorkspace('ws-1')
    );
    expect(definitionImportKeys.sources('ws-1')).toEqual(['definition-import-sources', 'ws-1']);
  });

  it('keeps query options and cache keys owned by their feature modules', () => {
    const entityScope = { kind: 'entity' as const, workspaceId: 'ws-1', entityId: 'entity-1' };

    expect(documentTypesQuery('ws-1').queryKey).toEqual(documentKeys.types('ws-1'));
    expect(contentScopeQuery(entityScope).queryKey).toEqual(contentScopeKey(entityScope));
    expect(hydratedEntitiesBySchemaQuery('ws-1', 'schema-1').queryKey).toEqual(
      entityKeys.list('ws-1', { schemaId: 'schema-1', view: 'full' })
    );
    expect(governanceSubmissionCountQuery('ws-1').queryKey).toEqual(
      governanceKeys.submissionCount('ws-1')
    );
    expect(governanceKeys.submissionCount('ws-1').slice(0, 3)).toEqual(
      governanceKeys.submissionsWorkspace('ws-1')
    );
  });
});

describe('workspace-scoped invalidation', () => {
  it('invalidates only entity query families belonging to the mutated workspace', async () => {
    const { client, invalidateQueries } = queryClientSpy();

    await invalidateEntityQueries(client, 'ws-1');

    expect(invalidateQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      ['entities', 'list', 'ws-1'],
      ['entities', 'detail', 'ws-1'],
      ['entities', 'count', 'ws-1'],
      ['entities', 'tree', 'ws-1'],
      ['entities', 'facets', 'ws-1'],
      ['entities', 'timelineMarkers', 'ws-1'],
      ['entities', 'relations', 'ws-1'],
      ['entities', 'typed-relations', 'ws-1'],
      ['entities', 'batch-relations', 'ws-1'],
      ['audit', 'log', 'ws-1'],
      ['audit', 'stats', 'ws-1'],
      ['workspace-analytics', 'ws-1']
    ]);
  });

  it('evicts only the deleted project and its workspace dependents', async () => {
    const { client, invalidateQueries, removeQueries } = queryClientSpy();

    await invalidateDeletedProject(client, 'ws-1', 'project-1');

    expect(removeQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      ['projects', 'detail', 'ws-1', 'project-1'],
      ['project-files', 'list', 'ws-1', 'project-1'],
      ['project-entities', 'ws-1', 'project-1']
    ]);
    expect(invalidateQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      ['projects', 'list', 'ws-1'],
      ['entity-projects', 'ws-1'],
      ['audit', 'log', 'ws-1'],
      ['audit', 'stats', 'ws-1'],
      ['workspace-analytics', 'ws-1']
    ]);
  });

  it('scopes entity project list invalidation to the workspace of the project update', async () => {
    const queryClient = new QueryClient();
    const firstEntity = { _uid: 'entity-1', _publicId: 'ENT-1' };
    const secondEntity = { _uid: 'entity-2', _publicId: 'ENT-2' };
    const otherWorkspaceEntity = { _uid: 'entity-3', _publicId: firstEntity._publicId };
    const firstEntityProjects = entityProjectsQuery('ws-1', firstEntity).queryKey;
    const secondEntityProjects = entityProjectsQuery('ws-1', secondEntity).queryKey;
    const otherWorkspaceEntityProjects = entityProjectsQuery('ws-2', otherWorkspaceEntity).queryKey;
    const projectEntities = projectEntitiesQuery('ws-1', 'PROJ-1').queryKey;

    queryClient.setQueryData(firstEntityProjects, []);
    queryClient.setQueryData(secondEntityProjects, []);
    queryClient.setQueryData(otherWorkspaceEntityProjects, []);
    queryClient.setQueryData(projectEntities, []);

    await invalidateProjectUpdateQueries(queryClient, 'ws-1');

    expect(queryClient.getQueryState(firstEntityProjects)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(secondEntityProjects)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherWorkspaceEntityProjects)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(projectEntities)?.isInvalidated).toBe(false);
  });

  it('evicts a deleted entity and refreshes relationship caches in its workspace', async () => {
    const { client, invalidateQueries, removeQueries } = queryClientSpy();

    await invalidateDeletedEntity(client, 'ws-1', 'entity-1');

    expect(removeQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      ['entities', 'detail', 'ws-1', 'entity-1'],
      ['entities', 'relations', 'ws-1', 'entity-1']
    ]);
    expect(invalidateQueries.mock.calls.map(([options]) => options.queryKey)).toContainEqual([
      'entities',
      'batch-relations',
      'ws-1'
    ]);
    expect(invalidateQueries.mock.calls.map(([options]) => options.queryKey)).toContainEqual([
      'entities',
      'dependents',
      'ws-1'
    ]);
    expect(
      invalidateQueries.mock.calls.every(([options]) => !options.queryKey.includes('ws-2'))
    ).toBe(true);
  });

  it('refreshes both template families after changing template status', async () => {
    const { client, invalidateQueries } = queryClientSpy();

    await invalidateTemplateStatus(client, 'ws-1', 'project-1');

    expect(invalidateQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      ['projects', 'list', 'ws-1'],
      ['audit', 'log', 'ws-1'],
      ['audit', 'stats', 'ws-1'],
      ['workspace-analytics', 'ws-1'],
      ['projects', 'detail', 'ws-1', 'project-1'],
      ['project-files', 'list', 'ws-1', 'project-1'],
      ['project-entities', 'ws-1', 'project-1'],
      ['project-templates', 'ws-1'],
      ['workspace-templates', 'ws-1']
    ]);
  });

  it('targets enum, schema, and saved-view mutations to one workspace', async () => {
    const { client, invalidateQueries, removeQueries } = queryClientSpy();

    await invalidateDeletedEnum(client, 'ws-1', 'enum-1');
    await invalidateDeletedSchema(client, 'ws-1', 'schema-1');
    await invalidateSavedViewQueries(client, 'ws-1');

    expect(invalidateQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      enumKeys.list('ws-1'),
      schemaKeys.list('ws-1'),
      viewKeys.workspaceLists('ws-1')
    ]);
    expect(removeQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      enumKeys.detail('ws-1', 'enum-1'),
      schemaKeys.detail('ws-1', 'schema-1')
    ]);
  });

  it('invalidates governance and notification queries only for the mutated workspace', async () => {
    const { client, invalidateQueries } = queryClientSpy();

    await invalidateGovernanceQueries(client, 'ws-1');
    await invalidateNotificationQueries(client, 'ws-1');

    expect(invalidateQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      governanceKeys.casesWorkspace('ws-1'),
      governanceKeys.subjectsWorkspace('ws-1'),
      governanceKeys.tasksWorkspace('ws-1'),
      governanceKeys.count('ws-1'),
      governanceKeys.submissionsWorkspace('ws-1'),
      governanceKeys.eventsWorkspace('ws-1'),
      notificationKeys.watched('ws-1'),
      notificationKeys.pinned('ws-1'),
      notificationKeys.list('ws-1'),
      notificationKeys.count('ws-1')
    ]);
    expect(
      invalidateQueries.mock.calls.every(([options]) => !options.queryKey.includes('ws-2'))
    ).toBe(true);
  });

  it('invalidates all job query families using the workspace run prefix', async () => {
    const { client, invalidateQueries } = queryClientSpy();

    await invalidateJobQueries(client, 'ws-1');

    expect(invalidateQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      jobKeys.servers('ws-1'),
      jobKeys.schedules('ws-1'),
      jobKeys.runsWorkspace('ws-1')
    ]);
  });

  it('supports invalidating only the job query family changed by a mutation', async () => {
    const { client, invalidateQueries } = queryClientSpy();

    await invalidateJobScheduleQueries(client, 'ws-1');
    await invalidateJobRunQueries(client, 'ws-1');

    expect(invalidateQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      jobKeys.schedules('ws-1'),
      jobKeys.runsWorkspace('ws-1')
    ]);
  });

  it('invalidates canonical definition-import dependencies only for the importing workspace', async () => {
    const { client, invalidateQueries } = queryClientSpy();

    await invalidateDefinitionImportQueries(client, 'ws-1');

    expect(invalidateQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      schemaKeys.list('ws-1'),
      enumKeys.list('ws-1'),
      documentKeys.typesRoot('ws-1'),
      relationSchemaKeys.list('ws-1'),
      fieldGroupKeys.list('ws-1'),
      dashboardKeys.list('ws-1'),
      auditKeys.workspaceLogs('ws-1')
    ]);
    expect(
      invalidateQueries.mock.calls.every(([options]) => !options.queryKey.includes('ws-2'))
    ).toBe(true);
  });

  it('keeps project content invalidation scoped to the project workspace', async () => {
    const { client, invalidateQueries } = queryClientSpy();

    await invalidateContentScope(client, {
      kind: 'project',
      workspaceId: 'ws-1',
      projectId: 'project-1'
    });

    const queryKeys = invalidateQueries.mock.calls.map(([options]) => options.queryKey);
    expect(queryKeys).toContainEqual(['project-files', 'list', 'ws-1', 'project-1']);
    expect(queryKeys).toContainEqual(['project-entities', 'ws-1', 'project-1']);
    expect(queryKeys.every(queryKey => !queryKey.includes('ws-2'))).toBe(true);
  });

  it('refreshes timeline batches of the mutated workspace after version and change-case mutations', async () => {
    const queryClient = new QueryClient();
    const timelineKey = entityTimelineBatchQuery('ws-1', ['e-1', 'e-2']).queryKey;
    const otherTimelineKey = entityTimelineBatchQuery('ws-2', ['e-1']).queryKey;
    const seed = () => {
      queryClient.setQueryData(timelineKey, {});
      queryClient.setQueryData(otherTimelineKey, {});
    };

    seed();
    await invalidateEntityVersionQueries(queryClient, 'ws-1', 'e-1');
    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherTimelineKey)?.isInvalidated).toBe(false);

    seed();
    await invalidateChangeCaseQueries(queryClient, 'ws-1', 'project-1', 'case-1');
    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherTimelineKey)?.isInvalidated).toBe(false);
  });
});

describe('timeline refresh after edits', () => {
  it('refetches an invalidated timeline batch when it remounts', async () => {
    const queryClient = createQueryClient();
    const options = entityTimelineBatchQuery('ws-1', ['e-1']);
    const queryFn = vi.fn().mockResolvedValue({});
    const observe = () =>
      new QueryObserver(queryClient, { ...options, queryFn, retry: false }).subscribe(() => {});

    observe()();
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(queryClient.getQueryState(options.queryKey)?.status).toBe('success')
    );

    await invalidateEntityVersionQueries(queryClient, 'ws-1', 'e-1');
    const unsubscribe = observe();
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));
    unsubscribe();
  });

  it('invalidates workspace audit and timeline once per bulk edit', async () => {
    const { client, invalidateQueries } = queryClientSpy();

    await invalidateEntityVersionBatchQueries(client, 'ws-1', ['e-1', 'e-2', 'e-3']);

    const keys = invalidateQueries.mock.calls.map(([options]) => options.queryKey);
    for (const id of ['e-1', 'e-2', 'e-3']) {
      expect(keys).toContainEqual(entityVersionKeys.list('ws-1', id));
    }
    expect(keys.filter(k => k[0] === 'entityTimeline')).toHaveLength(1);
    expect(keys.filter(k => k[0] === 'audit' && k[1] === 'log')).toHaveLength(1);
    expect(keys.filter(k => k[0] === 'audit' && k[1] === 'stats')).toHaveLength(1);
  });
});

describe('milestone reschedule cache refresh', () => {
  const dateQueryKeys = (workspaceId: string) => [
    milestonesQuery(workspaceId).queryKey,
    milestonesQuery(workspaceId, 'project-1').queryKey,
    changeCasesByProjectQuery(workspaceId, 'project-1').queryKey,
    changeCasesByEntityQuery(workspaceId, 'entity-1').queryKey,
    changeCasesByRelationQuery(workspaceId, 'relation-1').queryKey,
    changeCaseQuery(workspaceId, 'project-1', 'case-1').queryKey,
    entityTimelineBatchQuery(workspaceId, ['entity-1']).queryKey,
    entityTimelineMarkersQuery(workspaceId).queryKey
  ];

  it('invalidates every query carrying milestone dates, only in the mutated workspace', async () => {
    const queryClient = createQueryClient();
    for (const key of [...dateQueryKeys('ws-1'), ...dateQueryKeys('ws-2')]) {
      queryClient.setQueryData<unknown>(key, []);
    }

    await invalidateMilestoneQueries(queryClient, 'ws-1', 'milestone-1');

    const isInvalidated = (key: readonly unknown[]) =>
      queryClient.getQueryState(key)?.isInvalidated;
    expect(dateQueryKeys('ws-1').map(isInvalidated)).not.toContain(false);
    expect(dateQueryKeys('ws-2').map(isInvalidated)).not.toContain(true);
    queryClient.clear();
  });

  it('plots the new date when project entities remounts after a reschedule', async () => {
    const queryClient = createQueryClient();
    const milestones = milestonesQuery('ws-1', 'project-1');
    const changeCases = changeCasesByProjectQuery('ws-1', 'project-1');
    const milestoneOn = (date: string) => [{ id: 'milestone-1', target_date: date } as Milestone];
    const changeCaseOn = (date: string) => [
      {
        status: 'planned',
        milestone_id: 'milestone-1',
        target_date: date,
        members: [{ kind: 'entity' }]
      } as ChangeCase
    ];
    queryClient.setQueryData(milestones.queryKey, milestoneOn('2026-05-01'));
    queryClient.setQueryData(changeCases.queryKey, changeCaseOn('2026-05-01'));

    await invalidateMilestoneQueries(queryClient, 'ws-1', 'milestone-1');

    const milestoneObserver = new QueryObserver(queryClient, {
      ...milestones,
      queryFn: async () => milestoneOn('2026-06-01')
    });
    const changeCaseObserver = new QueryObserver(queryClient, {
      ...changeCases,
      queryFn: async () => changeCaseOn('2026-06-01')
    });
    const unsubscribers = [
      milestoneObserver.subscribe(() => {}),
      changeCaseObserver.subscribe(() => {})
    ];
    try {
      await vi.waitFor(() =>
        expect(
          buildTimelineMarkers(
            flattenChangeCaseMembers(changeCaseObserver.getCurrentResult().data ?? []),
            toMilestonesById(milestoneObserver.getCurrentResult().data ?? [])
          )
        ).toEqual([{ date: '2026-06-01', type: 'future_update', count: 1 }])
      );
    } finally {
      for (const unsubscribe of unsubscribers) unsubscribe();
      queryClient.clear();
    }
  });
});

describe('project diagram save cache refresh', () => {
  const savedDiagram = {
    kind: 'project',
    workspaceId: 'ws-1',
    projectId: 'project-1',
    fileId: 'diagram-1'
  } as const;
  const diagramFiles: DiagramEntityFile[] = [
    {
      file: {
        id: savedDiagram.fileId,
        project_id: savedDiagram.projectId,
        path: 'architecture.json',
        name: 'Architecture',
        size_bytes: 100,
        created_at: '2026-08-11T00:00:00.000Z',
        updated_at: '2026-08-11T00:00:00.000Z',
        type: 'diagram',
        content_metadata: null
      },
      project: { id: savedDiagram.projectId, public_id: 'PRJ-1', name: 'Project' }
    }
  ];

  it.each([
    { change: 'added', before: [], after: diagramFiles },
    { change: 'removed', before: diagramFiles, after: [] }
  ])('refetches on return after a reference is $change', async ({ before, after }) => {
    const queryClient = createQueryClient();
    const query = entityDiagramFilesQuery(savedDiagram.workspaceId, 'entity-1');
    const queryFn = vi.fn(async () => after);
    queryClient.setQueryData(query.queryKey, before);

    await refreshDiagramFileCaches(queryClient, savedDiagram);
    const observer = new QueryObserver(queryClient, { ...query, queryFn });
    const unsubscribe = observer.subscribe(() => {});
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(after));
      expect(queryFn).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('refetches an open related diagrams list only in the saved workspace', async () => {
    const queryClient = createQueryClient();
    const query = entityDiagramFilesQuery(savedDiagram.workspaceId, 'entity-1');
    const otherWorkspace = entityDiagramFilesQuery('ws-2', 'entity-1');
    const queryFn = vi.fn(async (): Promise<DiagramEntityFile[]> => []);
    queryClient.setQueryData(query.queryKey, diagramFiles);
    queryClient.setQueryData(otherWorkspace.queryKey, diagramFiles);
    const otherWorkspaceState = queryClient.getQueryState(otherWorkspace.queryKey);
    const observer = new QueryObserver(queryClient, { ...query, queryFn });
    const unsubscribe = observer.subscribe(() => {});
    try {
      await refreshDiagramFileCaches(queryClient, savedDiagram);

      expect(observer.getCurrentResult().data).toEqual([]);
      expect(queryFn).toHaveBeenCalledOnce();
      expect(queryClient.getQueryState(otherWorkspace.queryKey)).toBe(otherWorkspaceState);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});

describe('optimistic cache helpers', () => {
  it('updates and restores pinned-entity cache through the notification query module', async () => {
    const queryClient = new QueryClient();
    const first = {
      entity_id: 'entity-1',
      entity_public_id: 'ENT-1',
      entity_name: 'First entity',
      entity_slug: 'first-entity',
      schema_id: 'schema-1',
      created_at: '2026-08-11T00:00:00.000Z'
    };
    const second = { ...first, entity_id: 'entity-2', entity_public_id: 'ENT-2' };
    queryClient.setQueryData(notificationKeys.pinned('ws-1'), [first]);

    const addContext = await addPinnedEntityToCache(queryClient, 'ws-1', second);
    expect(queryClient.getQueryData(notificationKeys.pinned('ws-1'))).toEqual([second, first]);
    restorePinnedEntitiesCache(queryClient, 'ws-1', addContext);
    expect(queryClient.getQueryData(notificationKeys.pinned('ws-1'))).toEqual([first]);

    const removeContext = await removePinnedEntityFromCache(queryClient, 'ws-1', 'entity-1');
    expect(queryClient.getQueryData(notificationKeys.pinned('ws-1'))).toEqual([]);
    restorePinnedEntitiesCache(queryClient, 'ws-1', removeContext);
    expect(queryClient.getQueryData(notificationKeys.pinned('ws-1'))).toEqual([first]);
  });

  it('merges assessment response values and restores the previous response cache', async () => {
    const queryClient = new QueryClient();
    const fields = [
      {
        id: 'rating',
        label: 'Rating',
        type: 'rating',
        requirementLevel: 'required'
      }
    ] as AssessmentField[];
    const key = assessmentResponseKeys.occurrence('ws-1', 'assessment-1', 1);
    const previous = [
      {
        id: 'response-1',
        entity_id: 'entity-1',
        occurrence: 1,
        values: {},
        status: 'not_started' as const,
        updated_at: '2026-08-11T00:00:00.000Z',
        updated_by: null,
        updated_by_name: null
      }
    ];
    queryClient.setQueryData(key, previous);

    const context = await updateAssessmentResponseCache(
      queryClient,
      'ws-1',
      'assessment-1',
      fields,
      'fields',
      { id: 'user-1', display_name: 'User One' },
      'entity-1',
      { rating: 5 },
      1
    );
    expect(queryClient.getQueryData(key)).toMatchObject([
      {
        entity_id: 'entity-1',
        values: { rating: 5 },
        status: 'complete',
        updated_by: 'user-1'
      }
    ]);

    restoreAssessmentResponseCache(queryClient, 'ws-1', 'assessment-1', context);
    expect(queryClient.getQueryData(key)).toEqual(previous);
  });

  it('keeps optimistic assessment writes on the cycle they were started in', async () => {
    const queryClient = new QueryClient();
    const fields = [
      { id: 'note', label: 'Note', type: 'text', requirementLevel: 'required' }
    ] as AssessmentField[];
    const cycleOneKey = assessmentResponseKeys.occurrence('ws-1', 'assessment-1', 1);
    const cycleTwoKey = assessmentResponseKeys.occurrence('ws-1', 'assessment-1', 2);
    queryClient.setQueryData(cycleOneKey, []);
    queryClient.setQueryData(cycleTwoKey, []);

    // The assessment rolled over to cycle 2, but the edit was started in cycle 1
    const context = await updateAssessmentResponseCache(
      queryClient,
      'ws-1',
      'assessment-1',
      fields,
      'fields',
      null,
      'entity-1',
      { note: 'draft' },
      1
    );

    expect(queryClient.getQueryData(cycleOneKey)).toMatchObject([
      { entity_id: 'entity-1', occurrence: 1, values: { note: 'draft' } }
    ]);
    expect(queryClient.getQueryData(cycleTwoKey)).toEqual([]);

    restoreAssessmentResponseCache(queryClient, 'ws-1', 'assessment-1', context);
    expect(queryClient.getQueryData(cycleOneKey)).toEqual([]);
    expect(queryClient.getQueryData(cycleTwoKey)).toEqual([]);
  });
});

describe('refreshTeamQueriesAfterReplace', () => {
  it('updates the unfiltered list and refreshes only filtered queries of the same workspace', async () => {
    const queryClient = new QueryClient();
    const filteredKey = workspaceConfigKeys.teams('ws-1', 'eng', 5);
    const otherKey = workspaceConfigKeys.teams('ws-2', 'eng', 5);
    queryClient.setQueryData(filteredKey, [{ id: 't1', name: 'Engineering' }]);
    queryClient.setQueryData(otherKey, [{ id: 't1', name: 'Engineering' }]);
    queryClient.setQueryData(workspaceConfigKeys.teams('ws-1'), [
      { id: 't1', name: 'Engineering' }
    ]);

    const renamed = [{ id: 't1', name: 'Platform' }];
    const refetched = vi.fn().mockResolvedValue([]);
    queryClient.setQueryDefaults(filteredKey, { queryFn: refetched });

    await refreshTeamQueriesAfterReplace(queryClient, 'ws-1', renamed);

    expect(queryClient.getQueryData(workspaceConfigKeys.teams('ws-1'))).toEqual(renamed);
    expect(queryClient.getQueryState(workspaceConfigKeys.teams('ws-1'))?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(filteredKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherKey)?.isInvalidated).toBe(false);

    await queryClient.fetchQuery({ queryKey: filteredKey, staleTime: 0 });
    expect(refetched).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(filteredKey)).toEqual([]);
  });
});
