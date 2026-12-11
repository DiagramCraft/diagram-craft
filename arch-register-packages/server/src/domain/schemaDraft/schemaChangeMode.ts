import type { DatabaseAdapter } from '../../db/database';
import { httpAssert } from '../../utils/httpAssert';

/**
 * Guard for the direct create/update/delete routes of every schema-like definition. Checks the
 * workspace's schema change *mode* only: in `draft` mode those changes must be staged through the
 * schema draft API instead, whether or not any items are currently staged.
 */
export const assertDirectSchemaEditsAllowed = async (db: DatabaseAdapter, workspace: string) => {
  const mode = await db.schemaDraft.getSchemaChangeMode(workspace);
  httpAssert.true(mode === 'direct', {
    status: 409,
    message:
      'Schema changes must be staged in the schema draft while the workspace is in draft mode'
  });
};

/**
 * Blocks bulk definition changes (definition import) while there are staged items. Checks draft
 * *state* only, independent of the schema change mode: an empty draft in `draft` mode does not
 * block, while staged items block in either mode.
 */
export const assertNoPendingSchemaDraftItems = async (db: DatabaseAdapter, workspace: string) => {
  const items = await db.schemaDraft.listItems(workspace);
  httpAssert.true(items.length === 0, {
    status: 409,
    message: 'A schema draft is open; publish or discard it before importing definitions'
  });
};
