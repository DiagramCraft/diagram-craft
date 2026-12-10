import { oc } from '@orpc/contract';
import { z } from 'zod';
import { ws } from '@arch-register/api-types/common';
import {
  assessmentFieldSchema,
  assessmentGroupSchema,
  assessmentModeSchema
} from '@arch-register/api-types/assessmentContract';

const wsAndAssessmentId = ws.extend({
  assessmentId: z.string().describe('Assessment identifier')
});

const wsAssessmentAndEntityId = wsAndAssessmentId.extend({
  entityId: z.string().describe('Entity identifier')
});

const assessmentResponseStatusSchema = z
  .enum(['not_started', 'in_progress', 'complete'])
  .describe("Completion status derived from the assessment's required fields");

const assessmentResponseSchema = z.object({
  id: z.string().describe('Response identifier'),
  entity_id: z.string().describe('Entity this response belongs to'),
  occurrence: z.number().int().min(1).describe('Assessment cycle this response was recorded in'),
  values: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .describe('Recorded field values, keyed by assessment field id'),
  status: assessmentResponseStatusSchema,
  updated_at: z.string().describe('ISO 8601 last update timestamp'),
  updated_by: z.string().nullable().describe('User who last updated this response'),
  updated_by_name: z
    .string()
    .nullable()
    .describe('Display name of the user who last updated this response')
});

const assessmentCycleSchema = z.object({
  occurrence: z.number().int().min(1).describe('Assessment cycle this definition applies to'),
  mode: assessmentModeSchema,
  fields: z.array(assessmentFieldSchema).describe('Fields the cycle was answered with'),
  groups: z.array(assessmentGroupSchema).describe('Field groups the cycle was answered with'),
  scope: z.array(z.string()).describe('Schema ids that were in scope for the cycle'),
  entity_ids: z
    .array(z.string())
    .nullable()
    .describe('Entities in scope when the cycle ended; null when the cycle was not recorded'),
  recorded: z
    .boolean()
    .describe('False for the current cycle and for earlier cycles that predate recording')
});

const occurrenceQuerySchema = z
  .object({
    occurrence: z.coerce
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Assessment cycle to read. Defaults to the current cycle.')
  })
  .optional();

export const ASSESSMENT_OCCURRENCE_CONFLICT = 'assessment_occurrence_conflict';

const assessmentOccurrenceConflict = {
  CONFLICT: {
    message: 'The assessment moved to a different cycle since it was loaded.',
    data: z.object({
      reason: z.literal(ASSESSMENT_OCCURRENCE_CONFLICT),
      expected: z.literal(true),
      current_occurrence: z.number().int().min(1)
    })
  }
};

const upsertAssessmentResponseBodySchema = z.object({
  expected_occurrence: z
    .number()
    .int()
    .min(1)
    .describe(
      'Occurrence (cycle) the caller is editing. Mismatch with the current occurrence returns 409.'
    ),
  values: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .describe('Field values to merge into the response; null clears a field')
});

export const assessmentResponseContract = oc.tag('Assessments').router({
  assessmentResponses: {
    list: oc
      .route({
        method: 'GET',
        path: '/{workspace}/assessments/{assessmentId}/responses',
        inputStructure: 'detailed',
        summary: 'List assessment responses',
        description:
          'Retrieves the recorded responses for one cycle of the assessment, one per entity. Defaults to the current cycle.',
        tags: ['Assessments']
      })
      .input(z.object({ params: wsAndAssessmentId, query: occurrenceQuerySchema }))
      .output(z.array(assessmentResponseSchema)),
    upsert: oc
      .route({
        method: 'PUT',
        path: '/{workspace}/assessments/{assessmentId}/responses/{entityId}',
        inputStructure: 'detailed',
        summary: 'Record an assessment response',
        description:
          "Merges the given field values into the entity's response for this assessment. A null value clears that field.",
        tags: ['Assessments']
      })
      .input(
        z.object({
          params: wsAssessmentAndEntityId,
          body: upsertAssessmentResponseBodySchema
        })
      )
      .errors(assessmentOccurrenceConflict)
      .output(assessmentResponseSchema),
    getCycle: oc
      .route({
        method: 'GET',
        path: '/{workspace}/assessments/{assessmentId}/cycle',
        inputStructure: 'detailed',
        summary: 'Get the definition of an assessment cycle',
        description:
          'Retrieves the fields, mode and scope a cycle was answered under. Earlier cycles use the definition recorded when they ended; the current cycle and cycles that predate recording use the live definition.',
        tags: ['Assessments']
      })
      .input(z.object({ params: wsAndAssessmentId, query: occurrenceQuerySchema }))
      .output(assessmentCycleSchema),
    exportCsv: oc
      .route({
        method: 'GET',
        path: '/{workspace}/assessments/{assessmentId}/responses/export',
        inputStructure: 'detailed',
        outputStructure: 'detailed',
        summary: 'Export assessment results to CSV',
        description:
          'Exports the full results table for one cycle of the assessment (default: current) to a CSV file: one row per in-scope entity, one column per assessment field, plus standard entity columns.',
        tags: ['Assessments']
      })
      .input(z.object({ params: wsAndAssessmentId, query: occurrenceQuerySchema }))
      .output(
        z.object({
          headers: z
            .record(z.string(), z.string())
            .describe('Response headers including Content-Disposition'),
          body: z.instanceof(Blob).describe('CSV file as binary blob')
        })
      )
  }
});

export type AssessmentResponseStatus = z.infer<typeof assessmentResponseStatusSchema>;
export type AssessmentCycle = z.infer<typeof assessmentCycleSchema>;
export type AssessmentResponse = z.infer<typeof assessmentResponseSchema>;
export type UpsertAssessmentResponseRequest = z.infer<typeof upsertAssessmentResponseBodySchema>;
