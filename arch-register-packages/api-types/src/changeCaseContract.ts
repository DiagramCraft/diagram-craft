import { oc } from '@orpc/contract';
import { z } from 'zod';
import { wsAndId } from '@arch-register/api-types/common';

const deleteChangeCaseResponseSchema = z.object({
  success: z.literal(true),
  message: z.string()
});

const wsProjectAndCaseId = wsAndId.extend({
  caseId: z.string().describe('Change case identifier')
});

const wsProjectCaseAndMemberId = wsProjectAndCaseId.extend({
  memberId: z.string().describe('Change case member identifier')
});

const changeCaseStatusSchema = z
  .enum(['planned', 'in_approval', 'applied', 'rejected', 'withdrawn', 'cancelled', 'superseded'])
  .describe('Change case lifecycle status');

export const changeCaseMemberSchema = z.object({
  id: z.string().describe('Member identifier'),
  kind: z.enum(['entity', 'relation']).describe('Kind of record this member affects'),
  entity_id: z
    .string()
    .describe('Affected record identifier (a relation identifier when kind is "relation")'),
  relation_id: z
    .string()
    .nullable()
    .describe('Affected relation identifier when kind is "relation", otherwise null'),
  base_version: z.number().describe('Record version this member was planned against'),
  base_state: z.record(z.string(), z.unknown()).describe('Record state at planning time'),
  proposed_state: z.record(z.string(), z.unknown()).describe('Proposed record state'),
  applied_version_id: z
    .string()
    .nullable()
    .describe('Resulting record version identifier once this member has been applied')
});

export const changeCaseSummarySchema = z.object({
  id: z.string().describe('Change case identifier'),
  workspace: z.string().describe('Workspace identifier'),
  project_id: z.string().nullable().describe('Associated project identifier'),
  status: changeCaseStatusSchema,
  name: z.string().nullable().describe('Case name'),
  description: z.string().nullable().describe('Case description'),
  target_date: z.string().nullable().describe('Target date for the case (ISO 8601)'),
  milestone_id: z.string().nullable().describe('Associated milestone identifier'),
  commit_message: z.string().nullable().describe('Commit message describing the changes'),
  created_at: z.string().describe('ISO 8601 creation timestamp'),
  updated_at: z.string().describe('ISO 8601 last update timestamp'),
  applied_at: z
    .string()
    .nullable()
    .describe('ISO 8601 timestamp the case was applied, otherwise null')
});

export const changeCaseSchema = changeCaseSummarySchema.extend({
  members: z
    .array(changeCaseMemberSchema)
    .describe(
      'Affected entities and relations. Snapshot data omits fields the caller cannot view. ' +
        'For a relation the caller cannot view, both data objects are empty and identifiers and other snapshot metadata are retained.'
    )
});

const changeCaseMemberBodySchema = z
  .object({
    entityId: z.string().optional().describe('Existing entity to include in the case'),
    draftId: z.string().optional().describe('Temporary client-side entity identifier'),
    proposedState: z
      .record(z.string(), z.unknown())
      .describe('Proposed future state for the entity')
  })
  .refine(member => (member.entityId != null) !== (member.draftId != null), {
    message: 'A change case member must reference either an entity or a draft entity'
  });

const existingChangeCaseMemberBodySchema = z.object({
  entityId: z.string().describe('Existing entity to include in the case'),
  proposedState: z.record(z.string(), z.unknown()).describe('Proposed future state for the entity')
});

const existingRelationChangeCaseMemberBodySchema = z.object({
  relationId: z.string().describe('Existing relation instance to include in the case'),
  proposedState: z
    .record(z.string(), z.unknown())
    .describe('Proposed future state for the relation instance')
});

const newEntityDraftSchema = z.object({
  draftId: z.string().min(1).describe('Temporary client-side entity identifier'),
  state: z
    .record(z.string(), z.unknown())
    .describe('Initial project-scoped entity state; relations may contain draft IDs')
});

const createChangeCaseBodySchema = z
  .object({
    name: z.string().min(1, 'Case name is required').describe('Case name'),
    description: z.string().nullable().optional().describe('Case description'),
    targetDate: z.string().nullable().optional().describe('Target date (ISO 8601)'),
    milestoneId: z.string().nullable().optional().describe('Milestone identifier'),
    commitMessage: z.string().nullable().optional().describe('Commit message'),
    members: z.array(changeCaseMemberBodySchema).min(1).describe('Entities included in the case'),
    newEntities: z
      .array(newEntityDraftSchema)
      .optional()
      .default([])
      .describe('New project-scoped entities to create as part of saving the case')
  })
  .refine(body => !(body.targetDate != null && body.milestoneId != null), {
    message: 'A change case cannot specify both a target date and a milestone'
  });

const updateChangeCaseBodySchema = z.object({
  name: z.string().min(1, 'Case name is required').optional().describe('Case name'),
  targetDate: z.string().nullable().optional().describe('Target date (ISO 8601)'),
  milestoneId: z.string().nullable().optional().describe('Milestone identifier'),
  commitMessage: z.string().nullable().optional().describe('Commit message')
});

const saveChangeCaseDraftBodySchema = updateChangeCaseBodySchema
  .extend({
    members: z.array(changeCaseMemberBodySchema).min(1).describe('Entities included in the case'),
    newEntities: z
      .array(newEntityDraftSchema)
      .optional()
      .default([])
      .describe('New project-scoped entities to create as part of saving the case')
  })
  .refine(body => !(body.targetDate != null && body.milestoneId != null), {
    message: 'A change case cannot specify both a target date and a milestone'
  });

const changeCaseApplyConflictSchema = z.object({
  memberId: z.string().describe('Member identifier'),
  entityId: z.string().describe('Affected entity identifier'),
  baseVersion: z.number().describe('Entity version this member was planned against'),
  currentVersion: z.number().describe('Current live entity version'),
  stale: z.boolean().describe('Whether the entity changed since this member was planned')
});

const applyChangeCaseBodySchema = z.object({
  resolutions: z
    .array(
      z.object({
        memberId: z.string().describe('Member identifier'),
        resolvedEntityData: z
          .record(z.string(), z.unknown())
          .describe('Final entity state to apply, with any conflicts resolved')
      })
    )
    .min(1)
    .describe('Resolved state for every member of the case')
});

export const changeCaseContract = oc.tag('ChangeCases').router({
  changeCases: {
    listByProject: oc
      .route({
        method: 'GET',
        path: '/{workspace}/projects/{id}/change-cases',
        inputStructure: 'detailed',
        summary: 'List project change cases',
        description: 'Retrieves planned change cases for a project the caller can access.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsAndId }))
      .output(z.array(changeCaseSchema)),
    listByEntity: oc
      .route({
        method: 'GET',
        path: '/{workspace}/data/{id}/change-cases',
        inputStructure: 'detailed',
        summary: 'List planned change cases touching an entity',
        description:
          'Retrieves planned change cases involving this entity in projects the caller can access.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsAndId }))
      .output(z.array(changeCaseSchema)),
    listByRelation: oc
      .route({
        method: 'GET',
        path: '/{workspace}/relations/{id}/change-cases',
        inputStructure: 'detailed',
        summary: 'List planned change cases touching a relation',
        description:
          'Retrieves planned change cases involving this relation in projects the caller can access.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsAndId }))
      .output(z.array(changeCaseSchema)),
    get: oc
      .route({
        method: 'GET',
        path: '/{workspace}/projects/{id}/change-cases/{caseId}',
        inputStructure: 'detailed',
        summary: 'Get change case details',
        description:
          'Retrieves a change case belonging to the specified project, including its entity and relation members.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsProjectAndCaseId }))
      .output(changeCaseSchema),
    create: oc
      .route({
        method: 'POST',
        path: '/{workspace}/projects/{id}/change-cases',
        inputStructure: 'detailed',
        summary: 'Create a multi-entity change case',
        description: 'Creates a new planned change case covering one or more entities.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsAndId, body: createChangeCaseBodySchema }))
      .output(changeCaseSchema),
    addMember: oc
      .route({
        method: 'POST',
        path: '/{workspace}/projects/{id}/change-cases/{caseId}/members',
        inputStructure: 'detailed',
        summary: 'Add an entity to an existing change case',
        description: 'Adds a new member entity to a not-yet-applied change case.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsProjectAndCaseId, body: existingChangeCaseMemberBodySchema }))
      .output(changeCaseSchema),
    addRelationMember: oc
      .route({
        method: 'POST',
        path: '/{workspace}/projects/{id}/change-cases/{caseId}/relation-members',
        inputStructure: 'detailed',
        summary: 'Add a relation instance to an existing change case',
        description:
          'Adds a new member relation instance to a not-yet-applied change case. Relations are ' +
          'not project-scoped, so this only requires edit access to the relation itself. The ' +
          'proposed state may change field data only — a change that includes a different ' +
          'endpoint is rejected; re-pointing a relation is only possible by deleting it and ' +
          'creating a new one.',
        tags: ['ChangeCases']
      })
      .input(
        z.object({ params: wsProjectAndCaseId, body: existingRelationChangeCaseMemberBodySchema })
      )
      .output(changeCaseSchema),
    removeMember: oc
      .route({
        method: 'DELETE',
        path: '/{workspace}/projects/{id}/change-cases/{caseId}/members/{memberId}',
        inputStructure: 'detailed',
        summary: 'Remove an entity from a change case',
        description: 'Removes a member entity from a not-yet-applied change case.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsProjectCaseAndMemberId }))
      .output(changeCaseSchema),
    updateMember: oc
      .route({
        method: 'PUT',
        path: '/{workspace}/projects/{id}/change-cases/{caseId}/members/{memberId}',
        inputStructure: 'detailed',
        summary: "Update a member's proposed state",
        description: "Updates a single member entity's proposed future state within the case.",
        tags: ['ChangeCases']
      })
      .input(
        z.object({
          params: wsProjectCaseAndMemberId,
          body: z.object({
            proposedState: z.record(z.string(), z.unknown()).describe('Proposed future state')
          })
        })
      )
      .output(changeCaseSchema),
    update: oc
      .route({
        method: 'PUT',
        path: '/{workspace}/projects/{id}/change-cases/{caseId}',
        inputStructure: 'detailed',
        summary: 'Update change case fields',
        description: 'Updates the shared target date/milestone or commit message for the case.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsProjectAndCaseId, body: updateChangeCaseBodySchema }))
      .output(changeCaseSchema),
    saveDraft: oc
      .route({
        method: 'PUT',
        path: '/{workspace}/projects/{id}/change-cases/{caseId}/draft',
        inputStructure: 'detailed',
        summary: 'Save a planned change case draft',
        description: 'Atomically saves case members and creates any new project-scoped entities.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsProjectAndCaseId, body: saveChangeCaseDraftBodySchema }))
      .output(changeCaseSchema),
    checkApplyConflicts: oc
      .route({
        method: 'GET',
        path: '/{workspace}/projects/{id}/change-cases/{caseId}/apply-conflicts',
        inputStructure: 'detailed',
        summary: 'Check for base-version conflicts before applying',
        description:
          'Validates every member entity for base-version drift against its planned base version.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsProjectAndCaseId }))
      .output(z.array(changeCaseApplyConflictSchema)),
    apply: oc
      .route({
        method: 'POST',
        path: '/{workspace}/projects/{id}/change-cases/{caseId}/apply',
        inputStructure: 'detailed',
        summary: 'Apply a change case',
        description:
          'Applies every member entity update in one atomic transaction, after re-validating ' +
          'base versions.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsProjectAndCaseId, body: applyChangeCaseBodySchema }))
      .output(changeCaseSchema),
    withdraw: oc
      .route({
        method: 'POST',
        path: '/{workspace}/projects/{id}/change-cases/{caseId}/withdraw',
        inputStructure: 'detailed',
        summary: 'Withdraw a change case',
        description: 'Withdraws a not-yet-applied change case without applying any of its members.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsProjectAndCaseId }))
      .output(changeCaseSchema),
    remove: oc
      .route({
        method: 'DELETE',
        path: '/{workspace}/projects/{id}/change-cases/{caseId}',
        inputStructure: 'detailed',
        summary: 'Delete a still-planned change case',
        description:
          'Permanently deletes a change case that has not yet been applied. Use withdraw instead ' +
          'once a case has moved past planning.',
        tags: ['ChangeCases']
      })
      .input(z.object({ params: wsProjectAndCaseId }))
      .output(deleteChangeCaseResponseSchema)
  }
});

export type ChangeCase = z.infer<typeof changeCaseSchema>;
export type ChangeCaseMember = z.infer<typeof changeCaseMemberSchema>;
export type CreateChangeCaseRequest = z.infer<typeof createChangeCaseBodySchema>;
export type UpdateChangeCaseRequest = z.infer<typeof updateChangeCaseBodySchema>;
export type SaveChangeCaseDraftRequest = z.infer<typeof saveChangeCaseDraftBodySchema>;
export type ChangeCaseApplyConflict = z.infer<typeof changeCaseApplyConflictSchema>;
export type ApplyChangeCaseRequest = z.infer<typeof applyChangeCaseBodySchema>;
export type AddRelationChangeCaseMemberRequest = z.infer<
  typeof existingRelationChangeCaseMemberBodySchema
>;
