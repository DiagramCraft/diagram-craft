import { useMemo, useState } from 'react';
import { ProgressBar } from '../../../components/ProgressBar';
import { ASSESSMENT_STATUS_LABEL } from '../../../lib/assessmentStatus';
import { TbEdit, TbTrash, TbDownload } from 'react-icons/tb';
import { Button } from '@diagram-craft/app-components/Button';
import { DeleteConfirmationDialog } from '@diagram-craft/app-components/DeleteConfirmationDialog';
import { Tabs } from '@diagram-craft/app-components/Tabs';
import { Select } from '@diagram-craft/app-components/Select';
import type { ProjectDetail as ProjectDetailData } from '@arch-register/api-types/projectCrudContract';
import type {
  Assessment,
  CreateAssessmentRequest
} from '@arch-register/api-types/assessmentContract';
import type { EntitySummary } from '@arch-register/api-types/entityContract';
import { useWorkspaceContext } from '../../../layouts/WorkspaceContext';
import { exportAssessmentResponsesToCSV } from '../../../lib/assessmentCsv';
import { downloadBlob } from '../../../lib/browserDownload';
import { Banner } from '../../../components/Banner';
import { Chip } from '../../../components/Chip';
import { type MenuItem } from '../../../components/DropdownMenu';
import { TitleMenu } from '../../../components/TitleMenu';
import { MemberAvatar } from '../../../components/MemberAvatar';
import { DiscussionThread } from '../../discussions/DiscussionThread';
import {
  useProjectAssessments,
  useUpdateAssessment,
  useUpdateAssessmentStatus,
  useResumeAssessmentRecurrence,
  useDeleteAssessment
} from '../../../hooks/useAssessments';
import { useEntitiesBySchema } from '../../../hooks/useEntities';
import { useAssessmentResponses } from '../../../hooks/useAssessmentResponses';
import { useQuery } from '@tanstack/react-query';
import { assessmentCycleQuery } from '../../../queries/assessments';
import { ProjectScreenLayout } from '../shared/ProjectScreenLayout';
import { AssessmentEditorDialog } from './AssessmentEditorDialog';
import { AssessmentResponsesTable } from './AssessmentResponsesTable';
import { AssessmentSummaryTab } from './AssessmentSummaryTab';
import { EmptyState } from '../../../components/EmptyState';
import { getErrorMessage } from '../../../lib/http';
import styles from './AssessmentDetailsScreen.module.css';

import { deriveAssessmentOverview } from './assessmentDetailsViewModel';

const ASSESSMENT_STATUS_COLOR: Record<Assessment['status'], string> = {
  draft: 'var(--cmp-fg-dim)',
  open: 'var(--green)',
  closed: 'var(--warning-fg)',
  archived: 'var(--cmp-fg-disabled)'
};

type AssessmentFormData = Omit<CreateAssessmentRequest, 'project_id'>;

export const AssessmentDetailsScreen = ({
  project,
  projectId,
  assessmentId,
  initialTab,
  onBack
}: {
  project: ProjectDetailData;
  projectId: string;
  assessmentId: string;
  initialTab?: 'details' | 'summary' | 'discussion';
  onBack: () => void;
}) => {
  const { workspaceSlug, schemas, enums } = useWorkspaceContext();

  const { data: assessments = [] } = useProjectAssessments(workspaceSlug, projectId);
  const assessment = assessments.find(a => a.id === assessmentId);
  const updateMutation = useUpdateAssessment(workspaceSlug, project.id);
  const statusMutation = useUpdateAssessmentStatus(workspaceSlug, projectId);
  const resumeMutation = useResumeAssessmentRecurrence(workspaceSlug);
  const deleteMutation = useDeleteAssessment(workspaceSlug, projectId);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const scopeQueries = useEntitiesBySchema(
    workspaceSlug,
    assessment?.scope ?? [],
    assessment?.scope_conditions ?? []
  );
  const liveEntities = useMemo(
    () => scopeQueries.flatMap(q => q.data ?? []) as EntitySummary[],
    [scopeQueries]
  );

  // undefined = the current cycle; a stale or out-of-range pick falls back to current
  const [selectedCycle, setSelectedCycle] = useState<{
    assessmentId: string;
    occurrence: number;
  }>();
  const currentOccurrence = assessment?.current_occurrence ?? 1;
  const historicalOccurrence =
    selectedCycle?.assessmentId === assessmentId && selectedCycle.occurrence < currentOccurrence
      ? selectedCycle.occurrence
      : undefined;
  const isHistorical = historicalOccurrence !== undefined;
  const viewedOccurrence = historicalOccurrence ?? currentOccurrence;

  const { data: responses = [], isSuccess: responsesLoaded } = useAssessmentResponses(
    workspaceSlug,
    assessmentId,
    viewedOccurrence
  );

  // An ended cycle is shown under the definition it was answered with, not the live one
  const { data: cycle } = useQuery(
    assessmentCycleQuery(workspaceSlug, assessmentId, viewedOccurrence, isHistorical)
  );
  const cycleScopeQueries = useEntitiesBySchema(
    workspaceSlug,
    isHistorical ? (cycle?.scope ?? []) : []
  );
  const entities = useMemo(() => {
    if (!isHistorical) return liveEntities;
    const respondedIds = new Set(responses.map(r => r.entity_id));
    const recordedIds = cycle?.entity_ids ? new Set(cycle.entity_ids) : undefined;
    const byId = new Map<string, EntitySummary>();
    for (const entity of cycleScopeQueries.flatMap(q => q.data ?? []) as EntitySummary[]) {
      if (respondedIds.has(entity._uid) || recordedIds?.has(entity._uid)) {
        byId.set(entity._uid, entity);
      }
    }
    // Cycles that predate recording have no entity list; the live scope is the best available
    if (!recordedIds) {
      for (const entity of liveEntities) byId.set(entity._uid, entity);
    }
    return [...byId.values()];
  }, [isHistorical, liveEntities, cycleScopeQueries, cycle, responses]);
  const viewedAssessment = useMemo(
    () =>
      assessment && isHistorical && cycle
        ? {
            ...assessment,
            fields: cycle.fields,
            groups: cycle.groups,
            mode: cycle.mode,
            scope: cycle.scope
          }
        : assessment,
    [assessment, isHistorical, cycle]
  );
  const [tab, setTab] = useState<'details' | 'summary' | 'discussion'>(initialTab ?? 'details');

  const overview = useMemo(
    () =>
      deriveAssessmentOverview({
        entities,
        responses,
        fields: viewedAssessment?.fields ?? [],
        mode: viewedAssessment?.mode ?? 'fields'
      }),
    [viewedAssessment?.fields, viewedAssessment?.mode, entities, responses]
  );
  const { inScopeResponses, assessors, counts } = overview;

  const handleExport = async () => {
    try {
      const blob = await exportAssessmentResponsesToCSV(
        workspaceSlug,
        assessmentId,
        viewedOccurrence
      );
      const cycleSuffix = currentOccurrence > 1 ? `-cycle-${viewedOccurrence}` : '';
      downloadBlob(
        blob,
        `${assessment?.name ?? 'assessment'}-results${cycleSuffix}-${new Date().toISOString().split('T')[0]}.csv`
      );
    } catch (error) {
      console.error('Export failed:', error);
      alert('Failed to export assessment results. Please try again.');
    }
  };

  const baseBreadcrumbs = [{ label: 'Assessments', onClick: onBack }];

  if (!assessment) {
    return (
      <ProjectScreenLayout
        projectName={project.name}
        trailingBreadcrumbs={baseBreadcrumbs}
        title="Assessment"
      >
        <EmptyState framed title="Assessment not found" />
      </ProjectScreenLayout>
    );
  }

  const pct = entities.length > 0 ? Math.round((counts.complete / entities.length) * 100) : 0;

  const breadcrumbs = [...baseBreadcrumbs, { label: assessment.name }];

  const handleSave = async (data: AssessmentFormData, status: Assessment['status']) => {
    await updateMutation.mutateAsync({ assessmentId: assessment.id, data });
    if (status !== assessment.status) {
      await statusMutation.mutateAsync({ assessmentId: assessment.id, status });
    }
    setEditing(false);
  };

  const menuItems: MenuItem[] = [
    {
      label: 'Export CSV',
      icon: <TbDownload size={14} />,
      onClick: handleExport
    },
    ...(project.canEdit
      ? [
          {
            label: 'Delete',
            icon: <TbTrash size={14} />,
            danger: true,
            onClick: () => setDeleting(true)
          }
        ]
      : [])
  ];

  return (
    <>
      <ProjectScreenLayout
        projectName={project.name}
        trailingBreadcrumbs={breadcrumbs}
        title={assessment.name}
        chips={
          <Chip dot={ASSESSMENT_STATUS_COLOR[assessment.status]} tone="ghost">
            {ASSESSMENT_STATUS_LABEL[assessment.status]}
          </Chip>
        }
        description={assessment.description}
        actions={
          project.canEdit ? (
            <Button icon={<TbEdit size={12} />} onClick={() => setEditing(true)}>
              Edit
            </Button>
          ) : undefined
        }
        menu={
          menuItems.length > 0 ? (
            <TitleMenu label="Assessment actions" items={menuItems} />
          ) : undefined
        }
        meta={
          <div className={styles.metaGroup}>
            {currentOccurrence > 1 && (
              <Select.Root
                aria-label="Assessment cycle"
                value={String(viewedOccurrence)}
                onChange={v =>
                  setSelectedCycle(
                    v === undefined ? undefined : { assessmentId, occurrence: Number(v) }
                  )
                }
              >
                {Array.from({ length: currentOccurrence }, (_, i) => currentOccurrence - i).map(
                  n => (
                    <Select.Item key={n} value={String(n)}>
                      {n === currentOccurrence ? `Cycle ${n} (current)` : `Cycle ${n}`}
                    </Select.Item>
                  )
                )}
              </Select.Root>
            )}
            {assessors.length > 0 && (
              <div className={styles.assessors}>
                {assessors.map(a => (
                  <MemberAvatar
                    key={a.userId}
                    userId={a.userId}
                    name={a.name}
                    email={null}
                    size={20}
                  />
                ))}
              </div>
            )}
            <div className={styles.progress}>
              <span className={styles.progressLabel}>
                {counts.complete} / {entities.length} complete
              </span>
              <ProgressBar className={styles.progressBar} percent={pct} fillColor="var(--green)" />
            </div>
          </div>
        }
      >
        {assessment.recurrence_status === 'stalled' && (
          <Banner
            variant="warning"
            action={
              project.canEdit ? (
                <Button
                  disabled={resumeMutation.isPending}
                  onClick={() => resumeMutation.mutate(assessment.id)}
                >
                  Resume recurrence
                </Button>
              ) : undefined
            }
          >
            {resumeMutation.isError
              ? `Could not resume recurrence: ${getErrorMessage(resumeMutation.error)}`
              : 'Recurrence has stalled: the next cycle will not open automatically until it is resumed.'}
          </Banner>
        )}
        <div className={styles.tabs}>
          <Tabs.Root
            value={tab}
            onValueChange={v => setTab(v as 'details' | 'summary' | 'discussion')}
          >
            <Tabs.List>
              <Tabs.Trigger value="details">Details</Tabs.Trigger>
              <Tabs.Trigger value="summary">Summary</Tabs.Trigger>
              <Tabs.Trigger value="discussion">Discussion</Tabs.Trigger>
            </Tabs.List>
            <Tabs.Content value="details">
              {isHistorical && (
                <div className={styles.historicalNotice}>
                  Viewing responses from cycle {viewedOccurrence}. Earlier cycles are read-only.
                </div>
              )}
              <AssessmentResponsesTable
                assessment={viewedAssessment ?? assessment}
                entities={entities}
                overview={overview}
                occurrence={viewedOccurrence}
                readOnly={isHistorical || !responsesLoaded}
              />
            </Tabs.Content>
            <Tabs.Content value="summary">
              <AssessmentSummaryTab
                assessment={viewedAssessment ?? assessment}
                responses={inScopeResponses}
                entityCount={entities.length}
                enums={enums}
              />
            </Tabs.Content>
            <Tabs.Content value="discussion">
              <div className={styles.discussionPanel}>
                <DiscussionThread
                  workspaceId={workspaceSlug}
                  objectType="assessment"
                  objectId={assessment.id}
                />
              </div>
            </Tabs.Content>
          </Tabs.Root>
        </div>
      </ProjectScreenLayout>

      {editing && (
        <AssessmentEditorDialog
          assessment={assessment}
          schemas={schemas}
          isSaving={updateMutation.isPending}
          onSave={handleSave}
          onCancel={() => setEditing(false)}
        />
      )}

      <DeleteConfirmationDialog
        open={deleting}
        title="Delete assessment?"
        message={
          <>
            <b>{assessment.name}</b> will be permanently deleted.
          </>
        }
        detail={
          deleteError ||
          "This can't be undone. Assessments with recorded responses can't be deleted."
        }
        confirmLabel="Delete assessment"
        onConfirm={() => {
          setDeleteError('');
          deleteMutation.mutate(assessment.id, {
            onSuccess: () => {
              setDeleting(false);
              onBack();
            },
            onError: err => setDeleteError(getErrorMessage(err, 'Could not delete assessment'))
          });
        }}
        onCancel={() => {
          setDeleting(false);
          setDeleteError('');
        }}
      />
    </>
  );
};
