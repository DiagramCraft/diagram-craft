import type { DatabaseAdapter } from '../../db/database';
import { httpAssert } from '../../utils/httpAssert';

/**
 * Guard for the direct create/update/delete routes of every schema-like definition. In `draft`
 * mode those changes must be staged through the schema draft API instead.
 */
export const assertDirectSchemaChangeMode = async (db: DatabaseAdapter, workspace: string) => {
  const mode = await db.schemaDraft.getSchemaChangeMode(workspace);
  httpAssert.true(mode === 'direct', {
    status: 409,
    message:
      'Schema changes must be staged in the schema draft while the workspace is in draft mode'
  });
};

/** Blocks bulk definition changes while there are staged items. */
export const assertNoPendingSchemaDraftItems = async (db: DatabaseAdapter, workspace: string) => {
  const items = await db.schemaDraft.listItems(workspace);
  httpAssert.true(items.length === 0, {
    status: 409,
    message: 'A schema draft is open; publish or discard it before importing definitions'
  });
};
