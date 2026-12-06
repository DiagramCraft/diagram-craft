import { YJSRoot } from '@diagram-craft/collaboration/yjs/yjsCrdt';
import { Diagram } from '@diagram-craft/model/diagram';
import { DiagramDocument } from '@diagram-craft/model/diagramDocument';
import { RegularLayer } from '@diagram-craft/model/diagramLayerRegular';
import { AbstractEdgeDefinition } from '@diagram-craft/model/edgeDefinition';
import { EdgeDefinitionRegistry } from '@diagram-craft/model/edgeDefinitionRegistry';
import { NodeDefinitionRegistry } from '@diagram-craft/model/nodeDefinitionRegistry';
import * as serialization from '@diagram-craft/model/serialization/serialize';
import { StencilRegistry } from '@diagram-craft/model/stencilRegistry';
import { UnitOfWork } from '@diagram-craft/model/unitOfWork';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as Y from 'yjs';
import { DiagramAutoSave } from './diagramAutoSave';

class TestEdgeDefinition extends AbstractEdgeDefinition {
  constructor() {
    super('test-edge', 'Test edge');
  }
}

const primaryPath = 'file.json';
const tempPath = 'file.temp.json';

const setup = () => {
  vi.useFakeTimers();
  const yDoc = new Y.Doc();
  const registry = {
    nodes: new NodeDefinitionRegistry(),
    edges: new EdgeDefinitionRegistry(new TestEdgeDefinition()),
    stencils: new StencilRegistry()
  };
  const document = new DiagramDocument(registry, false, new YJSRoot(yDoc));
  const writer = vi.fn(async (_path: string, _content: string) => {});
  const autoSave = new DiagramAutoSave(yDoc, primaryPath, tempPath, writer);
  const diagram = new Diagram('diagram', 'Original', document);
  document.addDiagram(diagram);
  UnitOfWork.execute(diagram, uow => {
    diagram.layers.add(new RegularLayer('layer', 'Layer', [], diagram), uow);
  });
  onTestFinished(() => {
    autoSave.dispose();
    document.release();
    yDoc.destroy();
  });
  return {
    autoSave,
    writer,
    rename: (name: string) => UnitOfWork.execute(diagram, uow => diagram.setName(name, uow))
  };
};

const debounceSave = () => vi.advanceTimersByTimeAsync(2000);

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('DiagramAutoSave', () => {
  it('keeps a newer snapshot dirty when an older primary flush finishes', async () => {
    const { autoSave, writer, rename } = setup();
    await debounceSave();

    const pendingFlush = Promise.withResolvers<void>();
    writer.mockImplementationOnce(() => pendingFlush.promise);
    const olderFlush = autoSave.flushPrimaryIfDirty('room-enter');
    expect(writer).toHaveBeenLastCalledWith(primaryPath, expect.stringContaining('"Original"'));

    rename('Newer');
    await debounceSave();
    expect(writer).toHaveBeenLastCalledWith(tempPath, expect.stringContaining('"Newer"'));
    pendingFlush.resolve();
    await olderFlush;

    await autoSave.flushPrimaryIfDirty('room-leave');
    expect(writer).toHaveBeenNthCalledWith(4, primaryPath, expect.stringContaining('"Newer"'));
    await autoSave.flushPrimaryIfDirty('interval');
    expect(writer).toHaveBeenCalledTimes(4);
  });

  it('retries the dirty snapshot after a failed primary flush', async () => {
    const { autoSave, writer } = setup();
    await debounceSave();
    writer.mockRejectedValueOnce(new Error('Primary write failed'));

    await expect(autoSave.flushPrimaryIfDirty('room-enter')).rejects.toThrow(
      'Primary write failed'
    );
    await autoSave.flushPrimaryIfDirty('interval');
    expect(writer).toHaveBeenNthCalledWith(3, primaryPath, expect.stringContaining('"Original"'));
    await autoSave.flushPrimaryIfDirty('room-leave');
    expect(writer).toHaveBeenCalledTimes(3);
  });

  it('ignores an older serialization that finishes after a newer one', async () => {
    const { autoSave, writer, rename } = setup();
    const releaseOlderSerialization = Promise.withResolvers<void>();
    const serialize = serialization.serializeDiagramDocument;
    vi.spyOn(serialization, 'serializeDiagramDocument').mockImplementationOnce(async (...args) => {
      const snapshot = await serialize(...args);
      await releaseOlderSerialization.promise;
      return snapshot;
    });

    await debounceSave();
    expect(writer).not.toHaveBeenCalled();
    rename('Newer');
    await debounceSave();
    expect(writer).toHaveBeenCalledExactlyOnceWith(tempPath, expect.stringContaining('"Newer"'));

    releaseOlderSerialization.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await autoSave.flushPrimaryIfDirty('room-leave');
    expect(writer.mock.calls.map(([path]) => path)).toEqual([tempPath, primaryPath]);
    expect(writer).toHaveBeenLastCalledWith(primaryPath, expect.stringContaining('"Newer"'));
  });
});
