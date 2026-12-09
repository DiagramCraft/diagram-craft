import { describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../db/database';
import type { StagedStorageMutation, StorageAdapter } from '../../storage/storage.types';
import { MemoryStorage } from '../../storage/memory';
import { coordinateContentWrite } from './contentWriteCoordinator';

vi.mock('../../utils/logger', () => ({
  createLogger: () => ({
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  })
}));

const database = (transaction: DatabaseAdapter['core']['transaction']) =>
  ({
    core: { driver: 'sqlite', close: vi.fn(), transaction }
  }) as unknown as DatabaseAdapter;

const storageWith = (mutation: StagedStorageMutation): StorageAdapter => ({
  read: vi.fn(),
  exists: vi.fn(),
  write: vi.fn(),
  delete: vi.fn(),
  deleteAll: vi.fn(),
  stageWrite: vi.fn().mockResolvedValue(mutation),
  stageDelete: vi.fn().mockResolvedValue(mutation)
});

const mutation = (): StagedStorageMutation => ({
  commit: vi.fn().mockResolvedValue(undefined),
  rollback: vi.fn().mockResolvedValue(undefined),
  finalize: vi.fn().mockResolvedValue(undefined)
});

describe('coordinateContentWrite', () => {
  it('checks a rollback precondition after an in-flight save of the same node commits', async () => {
    const db = database(async callback => callback(db));
    const storage = new MemoryStorage();
    const newSaveStarted = Promise.withResolvers<void>();
    const commitNewSave = Promise.withResolvers<void>();
    const failure = new Error('Saved revision changed');
    const workspace = 'ws';
    const storageId = 'project';
    const nodeId = 'diagram';
    const base = { db, storage, scope: 'project', nodeIds: [nodeId] };
    const change = { type: 'write' as const, workspace, storageId, nodeId };
    await storage.write(workspace, storageId, nodeId, Buffer.from('edited'));

    const saving = coordinateContentWrite({
      ...base,
      operation: 'update',
      storageChanges: [{ ...change, content: Buffer.from('newer') }],
      beforeWrite: async () => {
        newSaveStarted.resolve();
        await commitNewSave.promise;
      },
      writeDatabase: async () => undefined
    });
    await newSaveStarted.promise;

    const checkRevision = vi.fn(async () => {
      const content = await storage.read(workspace, storageId, nodeId);
      if (content.toString() !== 'edited') throw failure;
    });
    const writeDatabase = vi.fn(async () => undefined);
    const reverting = coordinateContentWrite({
      ...base,
      operation: 'rollback',
      storageChanges: [{ ...change, content: Buffer.from('original') }],
      beforeWrite: checkRevision,
      writeDatabase
    });
    const rejected = expect(reverting).rejects.toBe(failure);
    commitNewSave.resolve();
    await saving;
    await rejected;

    expect(checkRevision).toHaveBeenCalledOnce();
    expect(writeDatabase).not.toHaveBeenCalled();
    expect((await storage.read(workspace, storageId, nodeId)).toString()).toBe('newer');
  });

  it('commits storage before the database and finalizes afterward', async () => {
    const calls: string[] = [];
    const staged = mutation();
    vi.mocked(staged.commit).mockImplementation(async () => {
      calls.push('storage');
    });
    vi.mocked(staged.finalize).mockImplementation(async () => {
      calls.push('cleanup');
    });
    const db = database(async callback => {
      calls.push('database');
      return callback(db);
    });

    await coordinateContentWrite({
      db,
      storage: storageWith(staged),
      operation: 'create',
      scope: 'project',
      nodeIds: ['node'],
      storageChanges: [
        {
          type: 'write',
          workspace: 'ws',
          storageId: 'project',
          nodeId: 'node',
          content: Buffer.from('content')
        }
      ],
      writeDatabase: async () => {
        calls.push('write');
      }
    });

    expect(calls).toEqual(['storage', 'database', 'write', 'cleanup']);
    expect(staged.rollback).not.toHaveBeenCalled();
  });

  it('rolls storage back when the database transaction fails', async () => {
    const staged = mutation();
    const failure = new Error('database failed');
    const db = database(async () => {
      throw failure;
    });

    await expect(
      coordinateContentWrite({
        db,
        storage: storageWith(staged),
        operation: 'update',
        scope: 'workspace',
        nodeIds: ['node'],
        storageChanges: [
          {
            type: 'write',
            workspace: 'ws',
            storageId: 'ws',
            nodeId: 'node',
            content: Buffer.from('new')
          }
        ],
        writeDatabase: async () => undefined
      })
    ).rejects.toBe(failure);

    expect(staged.rollback).toHaveBeenCalledOnce();
    expect(staged.finalize).not.toHaveBeenCalled();
  });

  it('fails the mutation when the transactional audit stage fails', async () => {
    const db = database(async callback => callback(db));
    const audit = vi.fn().mockRejectedValue(new Error('audit failed'));

    await expect(
      coordinateContentWrite({
        db,
        operation: 'move',
        scope: 'entity',
        nodeIds: ['node'],
        writeDatabase: async () => 'saved',
        afterCommit: [{ name: 'audit', run: audit }]
      })
    ).rejects.toThrow('audit failed');
    expect(audit).toHaveBeenCalledOnce();
  });

  it.each(['preview', 'references', 'revision'] as const)(
    'continues after a %s failure and runs later stages',
    async failedStage => {
      const db = database(async callback => callback(db));
      const later = vi.fn().mockResolvedValue(undefined);
      await expect(
        coordinateContentWrite({
          db,
          operation: 'update',
          scope: 'project',
          nodeIds: ['node'],
          writeDatabase: async () => 'saved',
          afterCommit: [
            {
              name: failedStage,
              run: vi.fn().mockRejectedValue(new Error(`${failedStage} failed`))
            },
            { name: 'audit', run: later }
          ]
        })
      ).resolves.toBe('saved');
      expect(later).toHaveBeenCalledOnce();
    }
  );

  it('does not run later stages after a transactional audit failure', async () => {
    const db = database(async callback => callback(db));
    const later = vi.fn().mockResolvedValue(undefined);

    await expect(
      coordinateContentWrite({
        db,
        operation: 'update',
        scope: 'project',
        nodeIds: ['node'],
        writeDatabase: async () => 'saved',
        afterCommit: [
          { name: 'audit', run: vi.fn().mockRejectedValue(new Error('audit failed')) },
          { name: 'preview', run: later }
        ]
      })
    ).rejects.toThrow('audit failed');
    expect(later).not.toHaveBeenCalled();
  });

  it('rolls back earlier storage mutations when a later commit fails', async () => {
    const first = mutation();
    const second = mutation();
    vi.mocked(second.commit).mockRejectedValue(new Error('second commit failed'));
    const storage = storageWith(first);
    vi.mocked(storage.stageWrite!).mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const db = database(async callback => callback(db));

    await expect(
      coordinateContentWrite({
        db,
        storage,
        operation: 'clone',
        scope: 'project',
        nodeIds: ['one', 'two'],
        storageChanges: [
          {
            type: 'write',
            workspace: 'ws',
            storageId: 'p',
            nodeId: 'one',
            content: Buffer.from('1')
          },
          {
            type: 'write',
            workspace: 'ws',
            storageId: 'p',
            nodeId: 'two',
            content: Buffer.from('2')
          }
        ],
        writeDatabase: async () => undefined
      })
    ).rejects.toThrow('second commit failed');
    expect(first.rollback).toHaveBeenCalledOnce();
    expect(second.rollback).toHaveBeenCalledOnce();
  });

  it('reports compensation failure without hiding the primary failure', async () => {
    const primary = new Error('database failed');
    const staged = mutation();
    vi.mocked(staged.rollback).mockRejectedValue(new Error('rollback failed'));
    const db = database(async () => {
      throw primary;
    });

    await expect(
      coordinateContentWrite({
        db,
        storage: storageWith(staged),
        operation: 'delete',
        scope: 'project',
        nodeIds: ['node'],
        storageChanges: [{ type: 'delete', workspace: 'ws', storageId: 'p', nodeId: 'node' }],
        writeDatabase: async () => undefined
      })
    ).rejects.toBe(primary);
  });

  it('fails the write when recovery took over the ledger row before the database commit', async () => {
    const staged = mutation();
    const transitionOperation = vi.fn().mockResolvedValue(false);
    const db = {
      core: {
        driver: 'sqlite',
        close: vi.fn(),
        transaction: async (fn: (tx: DatabaseAdapter) => Promise<unknown>) => fn(db)
      },
      contentReconciliation: {
        createOperation: vi.fn(async input => ({ ...input, attempt_count: 0 })),
        updateOperation: vi.fn(),
        transitionOperation
      }
    } as unknown as DatabaseAdapter;

    await expect(
      coordinateContentWrite({
        db,
        storage: storageWith(staged),
        operation: 'test',
        scope: 'scope',
        nodeIds: ['n'],
        storageChanges: [
          { type: 'write', workspace: 'ws', storageId: 's', nodeId: 'n', content: Buffer.from('x') }
        ],
        writeDatabase: async () => 'ok'
      })
    ).rejects.toThrow(/taken over by recovery/);

    // Recovery owns the rollback; the writer must not touch storage again or finalize
    expect(staged.rollback).not.toHaveBeenCalled();
    expect(staged.finalize).not.toHaveBeenCalled();
  });
});
