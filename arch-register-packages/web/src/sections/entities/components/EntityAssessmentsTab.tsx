import { useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { TbChevronRight, TbExternalLink } from 'react-icons/tb';
import type { EntityRecord } from '@arch-register/api-types/entityContract';
import type { EntitySchema } from '@arch-register/api-types/schemaContract';
import type { Assessment } from '@arch-register/api-types/assessmentContract';
import { computeAssessmentStatus } from '@arch-register/api-types/assessmentStatus';
import { Button } from '@diagram-craft/app-components/Button';
import { useProjects } from '../../../hooks/useProjects';
import { useAssessments } from '../../../hooks/useAssessments';
import {
  ASSESSMENT_CYCLE_CHANGED_MESSAGE,
  isAssessmentOccurrenceConflict,
  useAssessmentResponses,
  useUpsertAssessmentResponse
} from '../../../hooks/useAssessmentResponses';
import { assessmentResponsesQuery } from '../../../queries/assessments';
import { AssessmentFieldCell } from '../../projects/assessments/AssessmentFieldCells';
import { asProjectPublicId, projectDetailRoute } from '../../../routes/publicObjectRoutes';
import { MemberAvatar } from '../../../components/MemberAvatar';
import { EmptyState } from '../../../components/EmptyState';
import { Banner } from '../../../components/Banner';
import styles from './EntityAssessmentsTab.module.css';
import { EntityTabPage } from './EntityTabPage';
import { TbClipboardList } from 'react-icons/tb';

const STATUS_LABEL = {
  not_started: 'Not started',
  in_progress: 'In progress',
  complete: 'Complete'
} as const;

const CONFIRM_STATUS_LABEL = {
  not_started: 'Not confirmed',
  in_progress: 'Not confirmed',
  complete: 'Confirmed'
} as const;

// Assessment scope is defined by entity schema/type, not by explicit project membership
// (matches how the bulk fill grid resolves in-scope entities) — so candidate assessments
// come from every project the user can access, not just projects this entity is linked to.
const useRelevantAssessments = (workspaceId: string, schema: EntitySchema | null) => {
  const { data: projects = [] } = useProjects(workspaceId);
  const { data: assessments = [] } = useAssessments(workspaceId);

  return useMemo(() => {
    if (!schema) return [];
    const result: {
      assessment: Assessment;
      projectId: string;
      projectName: string;
      projectPublicId: string;
    }[] = [];
    assessments.forEach(assessment => {
      const project = projects.find(candidate => candidate.id === assessment.project_id);
      if (project) {
        if (
          (assessment.status === 'open' || assessment.status === 'closed') &&
          assessment.scope.includes(schema.id)
        ) {
          result.push({
            assessment,
            projectId: project.id,
            projectName: project.name,
            projectPublicId: project.public_id
          });
        }
      }
    });
    return result;
  }, [assessments, projects, schema]);
};

/** Open assessments in scope for the entity that it hasn't completed (or confirmed) yet. */
export const useUnansweredAssessmentCount = (
  workspaceId: string,
  entityId: string,
  schema: EntitySchema | null
) => {
  const open = useRelevantAssessments(workspaceId, schema).filter(
    ({ assessment }) => assessment.status === 'open'
  );
  const responses = useQueries({
    queries: open.map(({ assessment }) => assessmentResponsesQuery(workspaceId, assessment.id))
  });

  return open.filter(({ assessment }, index) => {
    const response = responses[index]?.data?.find(r => r.entity_id === entityId);
    const status =
      response?.status ?? computeAssessmentStatus(assessment.fields, undefined, assessment.mode);
    return status !== 'complete';
  }).length;
};

export const EntityAssessmentsTab = ({
  workspaceId,
  entity,
  schema
}: {
  workspaceId: string;
  entity: EntityRecord;
  schema: EntitySchema | null;
}) => {
  const relevant = useRelevantAssessments(workspaceId, schema);

  if (relevant.length === 0) {
    return (
      <EntityTabPage>
        <EmptyState
          framed
          icon={<TbClipboardList size={20} />}
          title="No open assessments"
          subtitle={`${schema?.name ?? 'This entity type'} isn't in scope for any open or closed assessment.`}
        />
      </EntityTabPage>
    );
  }

  return (
    <div className={styles.list}>
      {relevant.map(({ assessment, projectName, projectPublicId }) => (
        <AssessmentFillCard
          key={assessment.id}
          workspaceId={workspaceId}
          projectName={projectName}
          projectPublicId={projectPublicId}
          assessment={assessment}
          entityId={entity._uid}
        />
      ))}
    </div>
  );
};

const AssessmentFillCard = ({
  workspaceId,
  projectName,
  projectPublicId,
  assessment,
  entityId
}: {
  workspaceId: string;
  projectName: string;
  projectPublicId: string;
  assessment: Assessment;
  entityId: string;
}) => {
  const [open, setOpen] = useState(false);
  const { data: responses = [] } = useAssessmentResponses(workspaceId, assessment.id);
  const upsertResponse = useUpsertAssessmentResponse(
    workspaceId,
    assessment.id,
    assessment.fields,
    assessment.mode,
    assessment.current_occurrence
  );

  const response = responses.find(r => r.entity_id === entityId);
  const status =
    response?.status ?? computeAssessmentStatus(assessment.fields, undefined, assessment.mode);
  const statusLabel =
    assessment.mode === 'confirm' ? CONFIRM_STATUS_LABEL[status] : STATUS_LABEL[status];

  return (
    <div className={styles.card}>
      <button
        type="button"
        className={`${styles.head} ${open ? styles.headOpen : ''}`}
        onClick={() => setOpen(o => !o)}
      >
        <div className={styles.headBody}>
          <div className={styles.name}>{assessment.name}</div>
          {projectName && <div className={styles.proj}>{projectName}</div>}
        </div>
        <span className={`${styles.statusDot} ${styles[`st-${status}`]}`} />
        {statusLabel}
        {response?.updated_by && (
          <MemberAvatar
            userId={response.updated_by}
            name={response.updated_by_name}
            email={null}
            size={16}
          />
        )}
        <TbChevronRight
          size={12}
          className={`${styles.chevron} ${open ? styles.chevronOpen : ''}`}
        />
      </button>
      {open && (
        <div className={styles.body}>
          <div className={styles.viewLinkRow}>
            {projectPublicId && (
              <Link
                {...projectDetailRoute(workspaceId, asProjectPublicId(projectPublicId), {
                  section: 'assessments',
                  assessmentId: assessment.id
                })}
                className={styles.viewLink}
              >
                <TbExternalLink size={11} /> View in Assessments
              </Link>
            )}
          </div>
          {isAssessmentOccurrenceConflict(upsertResponse.error) && (
            <Banner variant="warning">{ASSESSMENT_CYCLE_CHANGED_MESSAGE}</Banner>
          )}
          {assessment.mode === 'confirm'
            ? status !== 'complete' && (
                <Button
                  disabled={assessment.status !== 'open'}
                  onClick={() => upsertResponse.mutate({ entityId, values: {} })}
                >
                  Confirm accurate
                </Button>
              )
            : (() => {
                const renderFieldRow = (field: (typeof assessment.fields)[number]) => (
                  <div key={field.id} className={styles.row}>
                    <div className={styles.label}>
                      {field.label}
                      {field.requirementLevel === 'optional' && (
                        <span className={styles.optionalLabel}> (optional)</span>
                      )}
                    </div>
                    <div className={styles.value}>
                      <AssessmentFieldCell
                        field={field}
                        value={response?.values[field.id]}
                        disabled={assessment.status !== 'open'}
                        onChange={value =>
                          upsertResponse.mutate({ entityId, values: { [field.id]: value } })
                        }
                      />
                    </div>
                  </div>
                );

                const ungroupedFields = assessment.fields.filter(f => !f.groupId);
                const groupedSections = assessment.groups
                  .map(group => ({
                    group,
                    fields: assessment.fields.filter(f => f.groupId === group.id)
                  }))
                  .filter(section => section.fields.length > 0);

                return (
                  <>
                    {ungroupedFields.map(renderFieldRow)}
                    {groupedSections.map(({ group, fields: groupFields }) => (
                      <div key={group.id} className={styles.groupSection}>
                        <hr className={styles.divider} />
                        <div className={styles.groupLabel}>{group.name}</div>
                        {group.description && (
                          <div className={styles.groupDescription}>{group.description}</div>
                        )}
                        {groupFields.map(renderFieldRow)}
                      </div>
                    ))}
                  </>
                );
              })()}
        </div>
      )}
    </div>
  );
};
