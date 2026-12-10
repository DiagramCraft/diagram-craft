import { oc } from '@orpc/contract';
import { z } from 'zod';
import { ws } from '@arch-register/api-types/common';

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
export type AssessmentResponse = z.infer<typeof assessmentResponseSchema>;
export type UpsertAssessmentResponseRequest = z.infer<typeof upsertAssessmentResponseBodySchema>;
