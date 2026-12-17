import type { AuthorizationContext } from '@arch-register/permissions';
import type { DatabaseAdapter } from '../../db/database';
import { httpAssert } from '../../utils/httpAssert';
import {
  mergeImportedFieldData,
  requireNoRestrictedFieldWrites
} from '../auth/fieldGroupAccessControl';
import { equalEntityValue } from './entityDiff';
import type { Entity } from './db/catalogDatabase';
import type { RelationDbResult } from './db/relationDatabase';
import { asRecord } from './changeCaseContext';
import { getRelationProposalData, relationToBaseState } from './relationHelpers';

export const requireNoRestrictedCaseMemberWrites = async (
  db: DatabaseAdapter,
  workspace: string,
  authCtx: AuthorizationContext,
  entity: Entity,
  proposedState: Record<string, unknown>
) => {
  const schemaId = String(proposedState['schema_id'] ?? entity.schema_id);
  const schema = await db.catalog.getSchema(workspace, schemaId);
  httpAssert.present(schema, { status: 400, message: `Schema '${schemaId}' not found` });

  const proposedData = asRecord(proposedState['data']);
  const changedFieldIds = Object.keys(proposedData).filter(
    fieldId => !equalEntityValue(entity.data[fieldId], proposedData[fieldId])
  );
  requireNoRestrictedFieldWrites(
    authCtx,
    schema,
    changedFieldIds,
    'You do not have permission to edit one or more restricted fields on this entity'
  );
};

export const prepareRelationCaseMemberState = async (
  db: DatabaseAdapter,
  workspace: string,
  authCtx: AuthorizationContext,
  relation: RelationDbResult,
  proposedState: Record<string, unknown>
) => {
  const baseline = relationToBaseState(relation);
  for (const [key, value] of Object.entries(proposedState)) {
    if (key === 'data') continue;
    const original = baseline[key];
    httpAssert.true(
      Object.hasOwn(baseline, key) &&
        value === (original instanceof Date ? original.toISOString() : original),
      { status: 400, message: `Changing relation proposal field '${key}' is not supported` }
    );
  }
  const data = getRelationProposalData(proposedState);
  httpAssert.present(data, {
    status: 400,
    message: 'A relation change proposal requires a data object'
  });

  const schemaId = relation.schema_id;
  const schema = await db.relation.getRelationSchema(workspace, schemaId);
  httpAssert.present(schema, { status: 400, message: `Relation schema '${schemaId}' not found` });

  // Like imports, proposals carry a snapshot of the caller's visible data. Retain
  // hidden values omitted from that snapshot and authorize all other changes.
  return { data: mergeImportedFieldData(authCtx, schema, relation.data, data) };
};
