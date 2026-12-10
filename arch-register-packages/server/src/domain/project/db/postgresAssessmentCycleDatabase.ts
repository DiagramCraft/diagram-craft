import { PostgresDatabaseBase } from '../../../db/postgresBase';
import { mapDatabaseRows, type DatabaseRow } from '../../../db/rowMappers';
import type { AssessmentCycleDatabase, AssessmentCycleDbResult } from './assessmentCycleDatabase';
import { assessmentCycleMapper } from './assessmentCycleDatabase';

export class PostgresAssessmentCycleDatabase
  extends PostgresDatabaseBase
  implements AssessmentCycleDatabase
{
  async getAssessmentCycle(workspace: string, assessmentId: string, occurrence: number) {
    const rows = await this.sql<DatabaseRow[]>`
      SELECT * FROM assessment_cycle
      WHERE workspace = ${workspace} AND assessment_id = ${assessmentId} AND occurrence = ${occurrence}
    `;
    return mapDatabaseRows(rows, assessmentCycleMapper)[0] ?? null;
  }

  async insertAssessmentCycleIfAbsent(input: AssessmentCycleDbResult) {
    await this.sql`
      INSERT INTO assessment_cycle (workspace, assessment_id, occurrence, mode, scope, scope_conditions, fields, groups, entity_ids, closed_at)
      VALUES (${input.workspace}, ${input.assessment_id}, ${input.occurrence}, ${input.mode},
        ${this.json(input.scope)}, ${this.json(input.scope_conditions)}, ${this.json(input.fields)},
        ${this.json(input.groups)}, ${this.json(input.entity_ids)}, ${input.closed_at})
      ON CONFLICT (workspace, assessment_id, occurrence) DO NOTHING
    `;
  }
}
