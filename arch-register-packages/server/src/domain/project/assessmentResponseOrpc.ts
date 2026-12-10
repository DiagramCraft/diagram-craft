import { implement } from '@orpc/server';
import type { DatabaseAdapter } from '../../db/database';
import type { AuthenticatedEvent } from '../../middleware/auth';
import { createOrpcHandler } from '../../utils/orpcHandler';
import { orpcErrorMiddleware } from '../../utils/orpcErrors';
import {
  listAssessmentResponses,
  upsertAssessmentResponse,
  exportAssessmentResponsesCsv,
  getAssessmentCycle
} from './assessmentResponseOperations';
import { assessmentResponseContract } from '@arch-register/api-types/assessmentResponseContract';

type ORPCContext = {
  db: DatabaseAdapter;
  event: AuthenticatedEvent;
};

const assessmentResponseRouter = implement(assessmentResponseContract)
  .$context<ORPCContext>()
  .use(orpcErrorMiddleware);

export const assessmentResponseORPCRouter = assessmentResponseRouter.router({
  assessmentResponses: {
    list: assessmentResponseRouter.assessmentResponses.list.handler(async ({ input, context }) => {
      return await listAssessmentResponses(
        context.db,
        input.params.workspace,
        input.params.assessmentId,
        context.event,
        input.query?.occurrence
      );
    }),
    upsert: assessmentResponseRouter.assessmentResponses.upsert.handler(
      async ({ input, context }) => {
        return await upsertAssessmentResponse(
          context.db,
          input.params.workspace,
          input.params.assessmentId,
          input.params.entityId,
          input.body,
          context.event
        );
      }
    ),
    getCycle: assessmentResponseRouter.assessmentResponses.getCycle.handler(
      async ({ input, context }) => {
        return await getAssessmentCycle(
          context.db,
          input.params.workspace,
          input.params.assessmentId,
          context.event,
          input.query?.occurrence
        );
      }
    ),
    exportCsv: assessmentResponseRouter.assessmentResponses.exportCsv.handler(
      async ({ input, context }) => {
        return await exportAssessmentResponsesCsv(
          context.db,
          input.params.workspace,
          input.params.assessmentId,
          context.event,
          input.query?.occurrence
        );
      }
    )
  }
});

export const createAssessmentResponseORPCHandler = (db: DatabaseAdapter) =>
  createOrpcHandler(assessmentResponseORPCRouter, {
    context: event => ({ db, event: event as AuthenticatedEvent })
  });
