import { SqliteDatabaseBase } from '../../../db/sqliteBase';
import type { AssessmentCycleDatabase, AssessmentCycleDbResult } from './assessmentCycleDatabase';
import { assessmentCycleMapper } from './assessmentCycleDatabase';

export class SqliteAssessmentCycleDatabase
  extends SqliteDatabaseBase
  implements AssessmentCycleDatabase
{
  async getAssessmentCycle(workspace: string, assessmentId: string, occurrence: number) {
    return this.get(
      'SELECT * FROM assessment_cycle WHERE workspace = ? AND assessment_id = ? AND occurrence = ?',
      [workspace, assessmentId, occurrence],
      assessmentCycleMapper
    );
  }

  async insertAssessmentCycleIfAbsent(input: AssessmentCycleDbResult) {
    this.run(
      `INSERT INTO assessment_cycle (workspace, assessment_id, occurrence, mode, scope, scope_conditions, fields, groups, entity_ids, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (workspace, assessment_id, occurrence) DO NOTHING`,
      [
        input.workspace,
        input.assessment_id,
        input.occurrence,
        input.mode,
        JSON.stringify(input.scope),
        JSON.stringify(input.scope_conditions),
        JSON.stringify(input.fields),
        JSON.stringify(input.groups),
        JSON.stringify(input.entity_ids),
        input.closed_at.toISOString()
      ]
    );
  }
}
