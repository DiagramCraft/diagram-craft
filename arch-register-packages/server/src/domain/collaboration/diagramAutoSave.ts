import * as Y from 'yjs';
import { YJSRoot } from '@diagram-craft/collaboration/yjs/yjsCrdt';
import { DiagramDocument } from '@diagram-craft/model/diagramDocument';
import { EdgeDefinitionRegistry } from '@diagram-craft/model/edgeDefinitionRegistry';
import { NodeDefinitionRegistry } from '@diagram-craft/model/nodeDefinitionRegistry';
import type { Registry } from '@diagram-craft/model/registry';
import { NoopMissingDefinitionReporter } from '@diagram-craft/model/abstractDefinitionRegistry';
import { AbstractEdgeDefinition } from '@diagram-craft/model/edgeDefinition';
import { StencilRegistry } from '@diagram-craft/model/stencilRegistry';
import { serializeDiagramDocument } from '@diagram-craft/model/serialization/serialize';
import { createLogger } from '../../utils/logger';

const log = createLogger('DiagramAutoSave');

const DEBOUNCE_MS = 2000;
const PRIMARY_SAVE_INTERVAL_MS = 5 * 60 * 1000;

class ServerEdgeDefinition extends AbstractEdgeDefinition {
  constructor() {
    super('server-default', 'server-default');
  }
}

const makeServerRegistry = (): Registry => {
  const nodes = new NodeDefinitionRegistry([], new NoopMissingDefinitionReporter());
  return {
    nodes,
    edges: new EdgeDefinitionRegistry(new ServerEdgeDefinition()),
    stencils: new StencilRegistry()
  };
};

export type AutoSaveWriter = (relPath: string, content: string) => Promise<unknown>;

export class DiagramAutoSave {
  private document: DiagramDocument | undefined;
  private disposed = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly primarySaveInterval: ReturnType<typeof setInterval>;
  private saveQueue = Promise.resolve();
  private updateRevision = 0;
  private serializedRevision = 0;
  private latestSerializedContent: string | undefined;
  private readonly savedContentByPath = new Map<string, string>();

  constructor(
    private readonly yDoc: Y.Doc,
    private readonly realRelPath: string,
    private readonly tempRelPath: string,
    private readonly writer: AutoSaveWriter,
    onPrimarySaveInterval: () => void
  ) {
    yDoc.on('update', this.handleUpdate);
    this.primarySaveInterval = setInterval(onPrimarySaveInterval, PRIMARY_SAVE_INTERVAL_MS);
  }

  private readonly handleUpdate = (
    _update: Uint8Array,
    _origin: unknown,
    _doc: Y.Doc,
    transaction: Y.Transaction
  ) => {
    // Building and serializing the server model can update local CRDT bookkeeping.
    if (transaction.local) return;
    const revision = ++this.updateRevision;
    this.cancelDebounce();
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.enqueueSave(async () => {
        if (revision !== this.updateRevision) return;
        await this.serializePending();
        await this.writeIfChanged(this.tempRelPath);
      }).catch(error => log.error(`Failed to save ${this.tempRelPath}`, error));
    }, DEBOUNCE_MS);
  };

  private cancelDebounce() {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
  }

  private enqueueSave(save: () => Promise<void>) {
    // Keep serialization and writes in order across debounced and primary saves.
    const operation = this.saveQueue.then(async () => {
      if (!this.disposed) await save();
    });
    // Keep the queue usable after a failed operation. The caller handles the error.
    this.saveQueue = operation.catch(() => {});
    return operation;
  }

  private async serializePending() {
    const revision = this.updateRevision;
    if (revision === this.serializedRevision) return;

    // Binding creates CRDT maps, so wait until the client has provided state.
    this.document ??= new DiagramDocument(makeServerRegistry(), false, new YJSRoot(this.yDoc));
    const serialized =
      this.document.diagrams.length > 0
        ? await serializeDiagramDocument(this.document, { anchorMode: 'stored' })
        : undefined;

    this.latestSerializedContent = serialized?.diagrams.length
      ? JSON.stringify(serialized, null, 2)
      : undefined;
    this.serializedRevision = revision;
  }

  private async writeIfChanged(path: string) {
    const content = this.latestSerializedContent;
    if (content === undefined || content === this.savedContentByPath.get(path)) return;

    await this.writer(path, content);
    this.savedContentByPath.set(path, content);
    log.info(`Saved ${path}`);
  }

  flushPrimaryIfDirty() {
    return this.enqueueSave(() => this.writeIfChanged(this.realRelPath));
  }

  flushPendingToPrimary() {
    return this.enqueueSave(async () => {
      this.cancelDebounce();
      await this.serializePending();
      await this.writeIfChanged(this.realRelPath);
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelDebounce();
    clearInterval(this.primarySaveInterval);
    this.yDoc.off('update', this.handleUpdate);
    this.document?.release();
  }
}
