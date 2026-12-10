import { oc } from '@orpc/contract';
import { z } from 'zod';
import { ws, namedGroupSchema } from '@arch-register/api-types/common';
import { filterConditionSchema } from '@arch-register/api-types/viewContract';

const wsAndAssessmentId = ws.extend({
  assessmentId: z.string().describe('Assessment identifier')
});

const requirementLevelSchema = z
  .enum(['required', 'optional'])
  .describe('Whether a response to this field is required or optional');

const baseAssessmentFieldSchema = z.object({
  id: z.string().describe('Unique field identifier'),
  label: z.string().describe('Field label shown to the person completing the assessment'),
  requirementLevel: requirementLevelSchema,
  groupId: z
    .string()
    .optional()
    .describe('Id of the presentation-only group this field belongs to; omitted means ungrouped')
});

export const assessmentGroupSchema = namedGroupSchema;

const ratingAssessmentFieldSchema = baseAssessmentFieldSchema.extend({
  type: z.literal('rating').describe('Numeric score field (1-5 by default)'),
  max: z
    .number()
    .int()
    .min(2)
    .max(10)
    .optional()
    .describe('Upper bound of the rating scale; defaults to 5 when omitted')
});

const assessmentEnumOptionSchema = z.object({
  value: z.string().describe('Stored option value'),
  label: z.string().describe('Displayed option label')
});

const enumAssessmentFieldSchema = z.union([
  baseAssessmentFieldSchema.extend({
    type: z.literal('enum').describe('Single-select field'),
    enumId: z.string().describe('Workspace enumeration identifier used for the option list')
  }),
  baseAssessmentFieldSchema.extend({
    type: z.literal('enum').describe('Single-select field'),
    options: z.array(assessmentEnumOptionSchema).min(1).describe('Assessment-local option list')
  })
]);

const textAssessmentFieldSchema = baseAssessmentFieldSchema.extend({
  type: z.literal('text').describe('Free-text notes field')
});

const derivedAssessmentFieldSchema = baseAssessmentFieldSchema
  .extend({
    type: z.literal('derived').describe('Read-only value derived from sibling fields'),
    requirementLevel: z.literal('optional').describe('Derived fields are never required'),
    expression: z.string().min(1).describe('Sandboxed expression used to calculate the value'),
    resultType: z
      .enum(['text', 'number', 'select', 'boolean', 'rating'])
      .describe('Underlying type of the calculated value'),
    enumId: z.string().optional().describe('Workspace enumeration for a derived select result'),
    options: z
      .array(assessmentEnumOptionSchema)
      .min(1)
      .optional()
      .describe('Assessment-local options for a derived select result')
  })
  .superRefine((field, ctx) => {
    if (field.resultType === 'select' && !field.enumId && !field.options) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['options'],
        message: 'Derived select fields require enumId or options'
      });
    }
    if (field.resultType !== 'select' && (field.enumId !== undefined || field.options)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['resultType'],
        message: 'Select options are only valid for derived select fields'
      });
    }
  });

export const assessmentFieldSchema = z
  .union([
    ratingAssessmentFieldSchema,
    enumAssessmentFieldSchema,
    textAssessmentFieldSchema,
    derivedAssessmentFieldSchema
  ])
  .describe('Assessment field definition');

export const assessmentModeSchema = z
  .enum(['fields', 'confirm'])
  .describe(
    'Whether entities are assessed by filling in fields, or by a single "confirmed accurate" action'
  );

const assessmentRecurrenceSchema = z
  .union([
    z.object({ type: z.literal('none') }),
    z.object({
      type: z.literal('weekly'),
      intervalWeeks: z.number().int().min(1).describe('Number of weeks between occurrences')
    }),
    z.object({
      type: z.literal('monthly'),
      intervalMonths: z.number().int().min(1).describe('Number of months between occurrences')
    })
  ])
  .describe('Recurrence rule; "none" means this is a one-off assessment');

/**
 * The shortest possible cycle length in days. Monthly cycles use 28 days (the shortest month) so a
 * response window that passes this check fits inside every cycle.
 */
export const minRecurrenceIntervalDays = (
  recurrence: z.infer<typeof assessmentRecurrenceSchema>
): number | null => {
  switch (recurrence.type) {
    case 'none':
      return null;
    case 'weekly':
      return recurrence.intervalWeeks * 7;
    case 'monthly':
      return recurrence.intervalMonths * 28;
  }
};

/**
 * Shared recurrence rules for the editor, create requests and the merged configuration on update:
 * a recurring assessment needs a positive response window that fits inside its shortest cycle.
 */
export const getAssessmentRecurrenceError = (
  recurrence: z.infer<typeof assessmentRecurrenceSchema>,
  responseWindowDays: number | null | undefined
): { message: string } | null => {
  if (recurrence.type === 'none') return null;
  if ((responseWindowDays ?? 0) <= 0) {
    return { message: 'Recurring assessments require a positive response_window_days' };
  }
  const minDays = minRecurrenceIntervalDays(recurrence);
  if (minDays !== null && (responseWindowDays ?? 0) > minDays) {
    return { message: 'The response window cannot be longer than the recurrence interval' };
  }
  return null;
};

const assessmentSchema = z.object({
  id: z.string().describe('Unique assessment identifier'),
  workspace: z.string().describe('Parent workspace identifier'),
  project_id: z.string().describe('Owning project identifier'),
  name: z.string().describe('Assessment name (must be unique within the project)'),
  description: z.string().describe('Assessment description'),
  status: z.enum(['draft', 'open', 'closed', 'archived']).describe('Assessment status'),
  mode: assessmentModeSchema,
  assessment_type_id: z
    .string()
    .nullable()
    .optional()
    .describe('Optional workspace-managed assessment type identifier'),
  scope: z.array(z.string()).describe('Entity schema ids this assessment applies to'),
  scope_conditions: z
    .array(filterConditionSchema)
    .describe(
      'Additional AND-combined entity filters this assessment scope applies. Reads may return a partial list that omits conditions on fields the caller cannot view; updates preserve those hidden conditions. Conditions on fields that no longer exist are removed when the list is resubmitted without them'
    ),
  fields: z.array(assessmentFieldSchema).describe('Assessment field definitions'),
  groups: z
    .array(assessmentGroupSchema)
    .describe('Named, presentation-only field groups, in display order'),
  assigned_team_ids: z
    .array(z.string())
    .describe('Teams assigned to this assessment; surfaced as governance inbox tasks when open'),
  due_at: z
    .string()
    .nullable()
    .describe('Optional ISO 8601 due date applied when the assessment opens'),
  recurrence: assessmentRecurrenceSchema,
  response_window_days: z
    .number()
    .int()
    .min(1)
    .nullable()
    .describe(
      'Days each occurrence stays open before its due date. A recurring assessment needs one after merging with the saved configuration; on update, omit to keep the saved window'
    ),
  current_occurrence: z
    .number()
    .int()
    .min(1)
    .describe('The current recurrence cycle number, starting at 1'),
  next_occurrence_at: z
    .string()
    .nullable()
    .describe('ISO 8601 timestamp when this assessment will next automatically reopen'),
  recurrence_status: z
    .enum(['none', 'active', 'stalled'])
    .describe(
      "Whether recurrence will reopen this assessment: 'none' when it is not open and recurring, 'active' when a successor run is pending, 'stalled' when the pending run was cancelled, failed or lost and recurrence must be resumed"
    ),
  response_count: z
    .number()
    .int()
    .min(0)
    .describe(
      'Number of entities with a recorded response. Reported as 0 when the caller cannot see every scope condition'
    ),
  completed_entity_count: z
    .number()
    .int()
    .min(0)
    .describe(
      'Number of entities whose response has all required fields filled in. May be 0 when the caller cannot see every scope condition'
    ),
  team_acknowledge_status: z
    .array(
      z.object({
        team_id: z.string().describe('Assigned team identifier'),
        team_name: z.string().describe('Assigned team display name'),
        status: z
          .enum(['open', 'completed', 'superseded'])
          .describe('Whether the team has acknowledged this assessment'),
        resolved_at: z
          .string()
          .nullable()
          .describe('ISO 8601 timestamp the team acknowledged, if resolved')
      })
    )
    .describe('Per-team acknowledge status for this assessment, derived from its governance case'),
  created_at: z.string().describe('ISO 8601 creation timestamp'),
  updated_at: z.string().describe('ISO 8601 last update timestamp')
});

const assessmentBodyBaseSchema = z
  .object({
    project_id: z.string().describe('Owning project identifier'),
    name: z.string().describe('Assessment name (must be unique within the project)'),
    description: z.preprocess(
      value => (value === undefined ? undefined : typeof value === 'string' ? value : ''),
      z.string().optional().describe('Assessment description')
    ),
    mode: assessmentModeSchema.optional().default('fields'),
    assessment_type_id: z
      .string()
      .nullable()
      .optional()
      .describe('Optional workspace-managed assessment type identifier'),
    scope: z.preprocess(
      value => (Array.isArray(value) ? value : undefined),
      z.array(z.string()).optional().describe('Entity schema ids this assessment applies to')
    ),
    scope_conditions: z.preprocess(
      value => (Array.isArray(value) ? value : undefined),
      z
        .array(filterConditionSchema)
        .optional()
        .describe(
          'Additional AND-combined entity filters this assessment scope applies. Reads may return a partial list that omits conditions on fields the caller cannot view; updates preserve those hidden conditions. Conditions on fields that no longer exist are removed when the list is resubmitted without them'
        )
    ),
    fields: z.preprocess(
      value => (Array.isArray(value) ? value : undefined),
      z.array(assessmentFieldSchema).optional().describe('Assessment field definitions')
    ),
    groups: z.preprocess(
      value => (Array.isArray(value) ? value : undefined),
      z.array(assessmentGroupSchema).optional().describe('Named, presentation-only field groups')
    ),
    assigned_team_ids: z.preprocess(
      value => (Array.isArray(value) ? value : undefined),
      z
        .array(z.string())
        .optional()
        .describe('Teams assigned to this assessment; surfaced as governance inbox tasks when open')
    ),
    due_at: z
      .string()
      .nullable()
      .optional()
      .describe('Optional ISO 8601 due date applied when the assessment opens'),
    recurrence: assessmentRecurrenceSchema
      .optional()
      .describe(
        'Recurrence rule; "none" means a one-off assessment. Defaults to "none" on create and keeps the current rule when omitted on update'
      ),
    response_window_days: z
      .number()
      .int()
      .min(1)
      .nullable()
      .optional()
      .describe('Days each occurrence stays open before its due date; required when recurring')
  })
  .refine(body => body.mode !== 'confirm' || !body.fields || body.fields.length === 0, {
    message: 'Confirm-only assessments cannot define fields',
    path: ['fields']
  });

const createAssessmentBodySchema = assessmentBodyBaseSchema.superRefine((body, ctx) => {
  const error = getAssessmentRecurrenceError(
    body.recurrence ?? { type: 'none' },
    body.response_window_days
  );
  if (error) {
    ctx.addIssue({ code: 'custom', message: error.message, path: ['response_window_days'] });
  }
});

// Omitted recurrence fields mean "keep the saved value", so the combined rule is validated against
// the merged, locked configuration in updateAssessment rather than here
const updateAssessmentBodySchema = assessmentBodyBaseSchema;

const updateAssessmentStatusBodySchema = z.object({
  status: z.enum(['draft', 'open', 'closed', 'archived']).describe('New assessment status')
});

export const assessmentContract = oc.tag('Assessments').router({
  assessments: {
    list: oc
      .route({
        method: 'GET',
        path: '/{workspace}/assessments',
        inputStructure: 'detailed',
        summary: 'List project assessments',
        description: 'Retrieves all assessment templates defined for the project.',
        tags: ['Assessments']
      })
      .input(z.object({ params: ws }))
      .output(z.array(assessmentSchema)),
    listForEntity: oc
      .route({
        method: 'GET',
        path: '/{workspace}/entities/{entityId}/assessments',
        inputStructure: 'detailed',
        summary: 'List assessments applicable to an entity',
        description:
          'Retrieves open and closed assessments whose scope, including scope conditions, includes the entity. Uses the same eligibility rules as recording responses.',
        tags: ['Assessments']
      })
      .input(
        z.object({
          params: ws.extend({ entityId: z.string().describe('Entity identifier') })
        })
      )
      .output(z.array(assessmentSchema)),
    get: oc
      .route({
        method: 'GET',
        path: '/{workspace}/assessments/{assessmentId}',
        inputStructure: 'detailed',
        summary: 'Get assessment details',
        description: 'Retrieves a specific assessment template by ID.',
        tags: ['Assessments']
      })
      .input(z.object({ params: wsAndAssessmentId }))
      .output(assessmentSchema),
    create: oc
      .route({
        method: 'POST',
        path: '/{workspace}/assessments',
        inputStructure: 'detailed',
        summary: 'Create assessment',
        description: 'Creates a new assessment template within the project.',
        tags: ['Assessments']
      })
      .input(z.object({ params: ws, body: createAssessmentBodySchema }))
      .output(assessmentSchema),
    update: oc
      .route({
        method: 'PUT',
        path: '/{workspace}/assessments/{assessmentId}',
        inputStructure: 'detailed',
        summary: 'Update assessment',
        description: 'Updates an existing assessment template.',
        tags: ['Assessments']
      })
      .input(z.object({ params: wsAndAssessmentId, body: updateAssessmentBodySchema }))
      .output(assessmentSchema),
    updateStatus: oc
      .route({
        method: 'PUT',
        path: '/{workspace}/assessments/{assessmentId}/status',
        inputStructure: 'detailed',
        summary: 'Update assessment status',
        description:
          'Sets the assessment status to draft, open, closed, or archived without deleting its data.',
        tags: ['Assessments']
      })
      .input(z.object({ params: wsAndAssessmentId, body: updateAssessmentStatusBodySchema }))
      .output(assessmentSchema),
    resumeRecurrence: oc
      .route({
        method: 'POST',
        path: '/{workspace}/assessments/{assessmentId}/recurrence/resume',
        inputStructure: 'detailed',
        summary: 'Resume assessment recurrence',
        description:
          'Schedules a new successor run for an open recurring assessment whose recurrence has stalled. Fails with 409 if recurrence is not stalled.',
        tags: ['Assessments']
      })
      .input(z.object({ params: wsAndAssessmentId }))
      .output(assessmentSchema),
    remove: oc
      .route({
        method: 'DELETE',
        path: '/{workspace}/assessments/{assessmentId}',
        inputStructure: 'detailed',
        summary: 'Delete assessment',
        description:
          'Permanently deletes an assessment template. Fails if it has any recorded responses.',
        tags: ['Assessments']
      })
      .input(z.object({ params: wsAndAssessmentId }))
      .output(
        z.object({
          success: z.boolean().describe('Whether the deletion was successful'),
          message: z.string().describe('Status message or error details')
        })
      )
  }
});

export type AssessmentRecurrence = z.infer<typeof assessmentRecurrenceSchema>;
export type AssessmentField = z.infer<typeof assessmentFieldSchema>;
export type AssessmentGroup = z.infer<typeof assessmentGroupSchema>;
export type AssessmentEnumOption = z.infer<typeof assessmentEnumOptionSchema>;
export type AssessmentEnumField = z.infer<typeof enumAssessmentFieldSchema>;
export type Assessment = z.infer<typeof assessmentSchema>;
export type CreateAssessmentRequest = z.infer<typeof createAssessmentBodySchema>;
export type UpdateAssessmentRequest = z.infer<typeof updateAssessmentBodySchema>;
export type UpdateAssessmentStatusRequest = z.infer<typeof updateAssessmentStatusBodySchema>;
