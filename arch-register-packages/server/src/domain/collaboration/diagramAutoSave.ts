import * as Y from 'yjs';
import { debounce } from '@diagram-craft/utils/debounce';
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

type DiagramSnapshot = { readonly sequence: number; readonly content: string };

export class DiagramAutoSave {
  // DiagramDocument is created lazily on the first Y.Doc update to avoid making
  // local CRDT mutations (via getMap) before the client has synced its state.
  // Creating it immediately would write empty Y.Maps into the shared doc, which
  // would win the CRDT conflict and overwrite the client's diagram data.
  private document: DiagramDocument | undefined;
  private readonly handleUpdate: () => void;
  private disposed = false;
  private readonly realRelPath: string;
  private readonly tempRelPath: string;
  private readonly primarySaveInterval: ReturnType<typeof setInterval>;
  private serializationSequence = 0;
  private latestCompletedSequence = 0;
  private latestSnapshot: DiagramSnapshot | undefined;
  private flushedSequence = 0;

  constructor(
    private readonly yDoc: Y.Doc,
    relPath: string,
    tempRelPath: string,
    private readonly writer: AutoSaveWriter
  ) {
    this.realRelPath = relPath;
    this.tempRelPath = tempRelPath;
    log.debug(`Setting up auto-save for ${relPath} → ${this.tempRelPath}`);

    const debouncedSave = debounce(() => {
      this.save().catch(err => log.error(`Failed to save ${this.tempRelPath}`, err));
    }, DEBOUNCE_MS);

    this.handleUpdate = () => {
      if (this.disposed) return;
      log.trace(`Update received for ${this.tempRelPath}, debouncing...`);
      debouncedSave();
    };

    yDoc.on('update', (_update, origin) => {
      log.trace(
        `RAW update event: origin=${origin}, disposed=${this.disposed}, hasDocument=${!!this.document}`
      );
    });
    yDoc.on('update', this.handleUpdate);

    this.primarySaveInterval = setInterval(() => {
      this.flushPrimaryIfDirty('interval').catch(err =>
        log.error(`Failed to save ${this.realRelPath}`, err)
      );
    }, PRIMARY_SAVE_INTERVAL_MS);
  }

  private async save() {
    if (this.disposed) return;
    if (!this.document) {
      // Bind lazily after the update burst has settled so we do not attach a
      // DiagramDocument while the initial  sync transaction is still in flight.
      log.debug(`First debounced save for ${this.tempRelPath} — creating DiagramDocument`);
      this.document = new DiagramDocument(makeServerRegistry(), false, new YJSRoot(this.yDoc));
    }
    if (this.document.diagrams.length === 0) {
      log.warn(`Skipping save for ${this.tempRelPath}: document has no diagrams`);
      return;
    }

    log.debug(`Serializing ${this.tempRelPath}...`);
    const sequence = ++this.serializationSequence;
    const serialized = await serializeDiagramDocument(this.document, { anchorMode: 'stored' });
    if (sequence < this.latestCompletedSequence) return;
    if (serialized.diagrams.length === 0) {
      log.warn(`Skipping save for ${this.tempRelPath}: serialized document has no diagrams`);
      return;
    }
    log.debug(`Serialized ${this.tempRelPath}: ${serialized.diagrams.length} diagram(s)`);
    const content = JSON.stringify(serialized, null, 2);
    this.latestCompletedSequence = sequence;
    if (content === this.latestSnapshot?.content) {
      log.trace(`Skipping unchanged auto-save payload for ${this.tempRelPath}`);
      return;
    }
    this.latestSnapshot = { sequence, content };
    await this.writer(this.tempRelPath, content);
    log.info(`Saved ${this.tempRelPath}`);
  }

  async flushPrimaryIfDirty(reason: 'interval' | 'room-enter' | 'room-leave' | 'dispose') {
    const snapshot = this.latestSnapshot;
    if (!snapshot || snapshot.sequence === this.flushedSequence) {
      return;
    }

    log.debug(`Flushing primary file for ${this.realRelPath} (${reason})`);
    await this.writer(this.realRelPath, snapshot.content);
    if (this.latestSnapshot === snapshot) this.flushedSequence = snapshot.sequence;
    log.info(`Saved ${this.realRelPath}`);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    log.debug(`Disposing auto-save for ${this.tempRelPath}`);
    clearInterval(this.primarySaveInterval);
    this.yDoc.off('update', this.handleUpdate);
    this.document?.release();
  }
}
