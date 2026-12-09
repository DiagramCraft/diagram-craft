import { randomUUID } from 'node:crypto';
import { HTTPError } from 'h3';
import type { DatabaseAdapter } from '../../db/database';
import type {
  StagedStorageMutation,
  StorageAdapter,
  StorageReconciliationOperation
} from '../../storage/storage.types';
import { createLogger } from '../../utils/logger';
import type { ContentReconciliationOperation } from './db/contentReconciliationDatabase';

const logger = createLogger('content-write');

/**
 * How long a live write owns its ledger row. While the lease is held, the recovery job does not
 * consider the row due, so it cannot roll back a write that is between storage commit and
 * database commit.
 */
const WRITER_LEASE_MS = 5 * 60_000;

class OwnershipLostError extends Error {
  constructor() {
    super('Content write was taken over by recovery before the database commit');
  }
}

export type ContentWriteStage = {
  name: 'preview' | 'references' | 'revision' | 'audit' | 'cleanup';
  run(db: DatabaseAdapter): Promise<void>;
};

export type ContentStorageChange =
  | { type: 'write'; workspace: string; storageId: string; nodeId: string; content: Buffer }
  | { type: 'delete'; workspace: string; storageId: string; nodeId: string };

type ContentWriteOptions<T> = {
  db: DatabaseAdapter;
  storage?: StorageAdapter;
  operation: string;
  scope: string;
  nodeIds: readonly string[];
  storageChanges?: readonly ContentStorageChange[];
  beforeWrite?(): Promise<void>;
  beforePublish?(db: DatabaseAdapter): Promise<void>;
  writeDatabase(db: DatabaseAdapter): Promise<T>;
  afterCommit?: readonly ContentWriteStage[];
};

const errorDetails = (error: unknown): Record<string, unknown> => {
  if (!(error instanceof Error)) return { message: String(error) };
  const details: Record<string, unknown> = { name: error.name, message: error.message };
  if ('code' in error) details.code = (error as { code: unknown }).code;
  if ('details' in error) details.details = (error as { details: unknown }).details;
  if (error.cause) details.cause = errorDetails(error.cause);
  return details;
};

const reportFailure = (
  level: 'warn' | 'error',
  message: string,
  context: Record<string, unknown>,
  error: unknown
) => logger[level](message, { ...context, error: errorDetails(error) });

const stageStorageChange = async (
  storage: StorageAdapter,
  change: ContentStorageChange,
  operationId: string
): Promise<StagedStorageMutation> => {
  if (change.type === 'write') {
    if (typeof storage.stageWrite === 'function') {
      return storage.stageWrite(
        change.workspace,
        change.storageId,
        change.nodeId,
        change.content,
        operationId
      );
    }
    return {
      commit: () =>
        storage.write(change.workspace, change.storageId, change.nodeId, change.content),
      rollback: async () => undefined,
      finalize: async () => undefined
    };
  }
  if (typeof storage.stageDelete === 'function') {
    return storage.stageDelete(change.workspace, change.storageId, change.nodeId, operationId);
  }
  return {
    commit: () => storage.delete(change.workspace, change.storageId, change.nodeId),
    rollback: async () => undefined,
    finalize: async () => undefined
  };
};

type ReconciliationPayload = {
  storageChanges: StorageReconciliationOperation[];
  stages: string[];
  committed: boolean;
  finalized: boolean;
  completedStages: string[];
};

const reconciliationAdapter = (db: DatabaseAdapter) =>
  (db as DatabaseAdapter & { contentReconciliation?: typeof db.contentReconciliation })
    .contentReconciliation;

const updateLedger = async (
  db: DatabaseAdapter,
  operation: ContentReconciliationOperation | null,
  payload: ReconciliationPayload,
  update: Parameters<NonNullable<DatabaseAdapter['contentReconciliation']>['updateOperation']>[1]
) => {
  if (!operation || !reconciliationAdapter(db)) return operation;
  return reconciliationAdapter(db)!.updateOperation(operation.id, {
    ...update,
    payload
  });
};

// Used on pre-commit failure paths: only applies while the writer still owns the row
const releaseLedger = async (
  db: DatabaseAdapter,
  operation: ContentReconciliationOperation,
  payload: ReconciliationPayload,
  update: Parameters<NonNullable<DatabaseAdapter['contentReconciliation']>['updateOperation']>[1]
) => {
  await reconciliationAdapter(db)?.transitionOperation(
    operation.id,
    { expectedStates: ['pending'] },
    { ...update, payload }
  );
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Reserve all affected storage nodes before waiting so overlapping writes run in submission order.
// The API and collaboration autosave share this coordinator in the application process.
const pendingWrites = new Map<string, Promise<void>>();

const reserveContentNodes = async <T>(keys: Set<string>, run: () => Promise<T>): Promise<T> => {
  if (keys.size === 0) return run();

  const predecessors = [...keys].map(key => pendingWrites.get(key));
  const completion = Promise.withResolvers<void>();
  for (const key of keys) pendingWrites.set(key, completion.promise);

  try {
    await Promise.all(predecessors);
    return await run();
  } finally {
    completion.resolve();
    for (const key of keys) {
      if (pendingWrites.get(key) === completion.promise) pendingWrites.delete(key);
    }
  }
};

export const coordinateContentWrite = <T>(options: ContentWriteOptions<T>): Promise<T> =>
  reserveContentNodes(
    new Set(
      options.storageChanges?.map(change => JSON.stringify([change.workspace, change.nodeId]))
    ),
    () => performContentWrite(options)
  );

// Keep the page reserved while reading its current state and calculating the write, even if it is
// metadata-only. The supplied writer already owns this reservation.
export type ContentWriter = typeof performContentWrite;

export const withContentNodeReservation = <T>(
  workspace: string,
  nodeId: string,
  run: (write: ContentWriter) => Promise<T>
): Promise<T> =>
  reserveContentNodes(new Set([JSON.stringify([workspace, nodeId])]), () =>
    run(performContentWrite)
  );

const performContentWrite = async <T>(options: ContentWriteOptions<T>): Promise<T> => {
  await options.beforeWrite?.();
  const operationId = randomUUID();
  const context = {
    operationId,
    operation: options.operation,
    scope: options.scope,
    nodeIds: options.nodeIds
  };
  const staged: StagedStorageMutation[] = [];
  const payload: ReconciliationPayload = {
    storageChanges: (options.storageChanges ?? []).map(change => ({
      operationId,
      action: change.type,
      workspace: change.workspace,
      scopeId: change.storageId,
      nodeId: change.nodeId
    })),
    stages: (options.afterCommit ?? []).map(stage => stage.name),
    committed: false,
    finalized: false,
    completedStages: []
  };
  let finalizeFailed = false;
  let ledger: ContentReconciliationOperation | null = null;
  const reconciliation = reconciliationAdapter(options.db);
  const ledgerWorkspace = options.storageChanges?.[0]?.workspace;

  if (reconciliation && ledgerWorkspace) {
    ledger = await reconciliation.createOperation({
      id: operationId,
      workspace: ledgerWorkspace,
      operation: options.operation,
      scope: options.scope,
      node_ids: [...options.nodeIds],
      payload,
      next_attempt_at: new Date(Date.now() + WRITER_LEASE_MS),
      created_at: new Date()
    });
  }

  const publishStorage = async () => {
    for (const mutation of staged) await mutation.commit();
  };
  const compensateStorage = async () => {
    for (const mutation of staged.splice(0).reverse()) {
      try {
        await mutation.rollback();
      } catch (error) {
        reportFailure('error', 'Storage compensation failed', context, error);
      }
    }
  };

  try {
    for (const change of options.storageChanges ?? []) {
      if (!options.storage) throw new Error('Storage adapter is required for storage changes');
      staged.push(await stageStorageChange(options.storage, change, operationId));
    }
    if (!options.beforePublish) await publishStorage();
  } catch (error) {
    await compensateStorage();
    if (ledger && reconciliation) {
      await releaseLedger(options.db, ledger, payload, {
        state: 'pending',
        last_error: errorMessage(error),
        attempt_count: ledger.attempt_count + 1,
        next_attempt_at: new Date(Date.now() + 60_000),
        updated_at: new Date()
      });
    }
    reportFailure('error', 'Storage staging failed', context, error);
    throw error;
  }

  let result: T;
  const markDatabaseCommitted = async (target: DatabaseAdapter) => {
    payload.committed = true;
    const owned = await target.contentReconciliation.transitionOperation(
      operationId,
      { expectedStates: ['pending'] },
      {
        state: 'database_committed',
        payload,
        last_error: null,
        next_attempt_at: new Date(Date.now() + 60_000),
        updated_at: new Date()
      }
    );
    if (!owned) throw new OwnershipLostError();
  };
  const writeAndAudit = async (tx: DatabaseAdapter) => {
    try {
      if (options.beforePublish) {
        await options.beforePublish(tx);
        await publishStorage();
      }
      const transactionResult = await options.writeDatabase(tx);
      for (const stage of options.afterCommit ?? []) {
        if (stage.name === 'audit') {
          await stage.run(tx);
          payload.completedStages.push(stage.name);
        }
      }
      if (ledger) await markDatabaseCommitted(tx);
      return transactionResult;
    } catch (error) {
      // For guarded writes, undo published storage before releasing the transaction's row lock.
      if (options.beforePublish && !(error instanceof OwnershipLostError)) {
        await compensateStorage();
      }
      throw error;
    }
  };
  try {
    result = options.db.core?.transaction
      ? await options.db.core.transaction(writeAndAudit)
      : await writeAndAudit(options.db);
  } catch (error) {
    if (error instanceof OwnershipLostError) {
      // Recovery owns the row and has already rolled storage back
      reportFailure('warn', 'Content write lost ownership to recovery', context, error);
      throw error;
    }
    // The database transaction did not commit, so recovery must roll back, not finalize
    payload.committed = false;
    await compensateStorage();
    if (ledger && reconciliation) {
      await releaseLedger(options.db, ledger, payload, {
        state: 'pending',
        last_error: errorMessage(error),
        attempt_count: ledger.attempt_count + 1,
        next_attempt_at: new Date(Date.now() + 60_000),
        updated_at: new Date()
      });
    }
    if (!HTTPError.isError(error) || error.status !== 409) {
      reportFailure('error', 'Database transaction failed', context, error);
    }
    throw error;
  }

  for (const mutation of staged) {
    try {
      await mutation.finalize();
    } catch (error) {
      finalizeFailed = true;
      reportFailure('warn', 'Storage cleanup failed', { ...context, stage: 'cleanup' }, error);
      if (ledger && reconciliation) {
        await updateLedger(options.db, ledger, payload, {
          state: 'resolving',
          last_error: errorMessage(error),
          next_attempt_at: new Date(Date.now() + 60_000),
          updated_at: new Date()
        });
      }
    }
  }
  payload.finalized = !finalizeFailed;
  for (const stage of (options.afterCommit ?? []).filter(stage => stage.name !== 'audit')) {
    try {
      await stage.run(options.db);
      payload.completedStages.push(stage.name);
    } catch (error) {
      reportFailure(
        'warn',
        'Best-effort content stage failed',
        { ...context, stage: stage.name },
        error
      );
      if (ledger && reconciliation) {
        await updateLedger(options.db, ledger, payload, {
          state: 'failed',
          last_error: `${stage.name}: ${errorMessage(error)}`,
          attempt_count: ledger.attempt_count + 1,
          next_attempt_at: new Date(Date.now() + 60_000),
          updated_at: new Date()
        });
      }
    }
  }

  if (
    ledger &&
    reconciliation &&
    payload.finalized &&
    payload.completedStages.length === payload.stages.length
  ) {
    await updateLedger(options.db, ledger, payload, {
      state: 'resolved',
      last_error: null,
      resolved_at: new Date(),
      updated_at: new Date()
    });
  }

  return result;
};
