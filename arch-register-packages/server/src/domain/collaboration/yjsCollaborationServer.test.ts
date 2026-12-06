import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { type RawData } from 'ws';
import { YJSRoot } from '@diagram-craft/collaboration/yjs/yjsCrdt';
import { AbstractEdgeDefinition } from '@diagram-craft/model/edgeDefinition';
import { Diagram } from '@diagram-craft/model/diagram';
import { DiagramDocument } from '@diagram-craft/model/diagramDocument';
import { EdgeDefinitionRegistry } from '@diagram-craft/model/edgeDefinitionRegistry';
import { NodeDefinitionRegistry } from '@diagram-craft/model/nodeDefinitionRegistry';
import { RegularLayer } from '@diagram-craft/model/diagramLayerRegular';
import { StencilRegistry } from '@diagram-craft/model/stencilRegistry';
import { UnitOfWork } from '@diagram-craft/model/unitOfWork';
import type { AutoSaveWriter } from './diagramAutoSave';
import { YjsCollaborationServer } from './yjsCollaborationServer';
import type { RoomGrant } from './roomAuthorizer';

vi.mock('../../utils/logger', () => ({
  createLogger: () => ({
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  })
}));

const grant = (readOnly = false): RoomGrant => ({
  userId: readOnly ? 'read-only-user' : 'editor-user',
  workspace: 'workspace-1',
  storageScope: 'project-1',
  fileId: 'file-1',
  readOnly,
  tokenExpiresAt: Math.floor(Date.now() / 1000) + 3600
});

const openServer = async (collaboration: YjsCollaborationServer) => {
  const server = createServer();
  collaboration.bind(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { server, url: `ws://127.0.0.1:${port}/ws` };
};

const closeServer = async (server: Server, collaboration: YjsCollaborationServer) => {
  await collaboration.close();
  await new Promise<void>((resolve, reject) =>
    server.close(error => (error ? reject(error) : resolve()))
  );
};

const openSocket = (url: string, cookie = 'editor'): Promise<WebSocket> =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers: { Cookie: cookie } });
    socket.once('open', () => resolve(socket));
    socket.once('error', reject);
  });

const upgradeStatus = (url: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.once('unexpected-response', (_request, response) => {
      resolve(response.statusCode ?? 0);
      socket.close();
    });
    socket.once('error', error => reject(error));
  });

const writeSyncStep1 = (doc: Y.Doc) => {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0);
  syncProtocol.writeSyncStep1(encoder, doc);
  return encoding.toUint8Array(encoder);
};

const writeUpdate = (update: Uint8Array) => {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0);
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
};

const processServerMessage = (socket: WebSocket, doc: Y.Doc, data: Buffer) => {
  const decoder = decoding.createDecoder(new Uint8Array(data));
  const encoder = encoding.createEncoder();
  const messageType = decoding.readVarUint(decoder);
  if (messageType !== 0) return;

  encoding.writeVarUint(encoder, 0);
  syncProtocol.readSyncMessage(decoder, encoder, doc, socket);
  if (encoding.length(encoder) > 1) socket.send(encoding.toUint8Array(encoder));
};

describe('YjsCollaborationServer authorization and read-only behavior', () => {
  const resources: Array<{ server: Server; collaboration: YjsCollaborationServer }> = [];

  afterEach(async () => {
    await Promise.all(
      resources.splice(0).map(({ server, collaboration }) => closeServer(server, collaboration))
    );
  });

  it('rejects a room before the WebSocket upgrade when authorization denies it', async () => {
    const collaboration = new YjsCollaborationServer('/ws', undefined, undefined, async () => ({
      status: 403
    }));
    const opened = await openServer(collaboration);
    resources.push({ ...opened, collaboration });

    await expect(upgradeStatus(`${opened.url}/workspace-1/project-1/file-1.json`)).resolves.toBe(
      403
    );
  });

  it('allows initial sync but drops updates from read-only connections', async () => {
    const collaboration = new YjsCollaborationServer(
      '/ws',
      undefined,
      undefined,
      async request => ({ grant: grant(request.headers.cookie === 'read-only') })
    );
    const opened = await openServer(collaboration);
    resources.push({ ...opened, collaboration });

    const editor = await openSocket(`${opened.url}/workspace-1/project-1/file-1.json`);
    const seed = new Y.Doc();
    seed.getMap('state').set('allowed', true);
    editor.send(writeUpdate(Y.encodeStateAsUpdate(seed)));

    const readOnly = await openSocket(
      `${opened.url}/workspace-1/project-1/file-1.json`,
      'read-only'
    );
    const readOnlyDoc = new Y.Doc();
    readOnly.on('message', data =>
      processServerMessage(readOnly, readOnlyDoc, Buffer.from(data as Buffer))
    );
    readOnly.send(writeSyncStep1(readOnlyDoc));

    await viWaitFor(() => readOnlyDoc.getMap('state').get('allowed') === true);

    readOnlyDoc.getMap('state').set('rogue', true);
    readOnly.send(writeUpdate(Y.encodeStateAsUpdate(readOnlyDoc)));

    const observer = await openSocket(`${opened.url}/workspace-1/project-1/file-1.json`);
    const observerDoc = new Y.Doc();
    observer.on('message', data =>
      processServerMessage(observer, observerDoc, Buffer.from(data as Buffer))
    );
    observer.send(writeSyncStep1(observerDoc));

    await viWaitFor(() => observerDoc.getMap('state').get('allowed') === true);
    expect(observerDoc.getMap('state').get('rogue')).toBeUndefined();

    editor.close();
    readOnly.close();
    observer.close();
  });
});

const viWaitFor = async (predicate: () => boolean) => {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for Yjs state');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

const roomName = 'workspace-1/project-1/file-1.json';
const tempPath = `${roomName}.autosave`;

class TestEdgeDefinition extends AbstractEdgeDefinition {
  constructor() {
    super('test-edge', 'Test edge');
  }
}

const createDiagram = () => {
  const root = new YJSRoot();
  const document = new DiagramDocument(
    {
      nodes: new NodeDefinitionRegistry(),
      edges: new EdgeDefinitionRegistry(new TestEdgeDefinition()),
      stencils: new StencilRegistry()
    },
    false,
    root
  );
  const diagram = new Diagram('diagram', 'Initial', document);
  UnitOfWork.execute(diagram, uow => {
    diagram.layers.add(new RegularLayer('layer', 'Default', [], diagram), uow);
  });
  document.addDiagram(diagram);
  return { document, diagram, doc: root.yDoc };
};

const readRoom = async (socket: WebSocket) => {
  const received = Promise.withResolvers<unknown>();
  const onMessage = (data: RawData) => {
    const decoder = decoding.createDecoder(new Uint8Array(data as Buffer));
    if (decoding.readVarUint(decoder) !== 0 || decoding.readVarUint(decoder) !== 1) return;
    socket.off('message', onMessage);
    const doc = new Y.Doc();
    try {
      syncProtocol.readSyncStep2(decoder, doc, socket);
      received.resolve(doc.getMap('data').toJSON());
    } finally {
      doc.destroy();
    }
  };
  socket.on('message', onMessage);
  const empty = new Y.Doc();
  socket.send(writeSyncStep1(empty));
  empty.destroy();
  return received.promise;
};

const expectRoomName = async (socket: WebSocket, name: string) => {
  // The sync reply is processed after the update frame sent on this socket.
  expect(await readRoom(socket)).toMatchObject({
    diagrams: { diagram: { value: { name } } }
  });
};

const disconnect = async (socket: WebSocket) => {
  const closed = once(socket, 'close');
  socket.close();
  await closed;
};

const savedName = (content: string) => JSON.parse(content).diagrams[0].name;

describe('YjsCollaborationServer final autosave', () => {
  let resource: { server: Server; collaboration: YjsCollaborationServer } | undefined;
  const sockets: WebSocket[] = [];
  const documents: ReturnType<typeof createDiagram>[] = [];

  const start = async (writer: AutoSaveWriter, resolveTempPath = () => tempPath) => {
    vi.useFakeTimers();
    const collaboration = new YjsCollaborationServer('/ws', writer, resolveTempPath, async () => ({
      grant: grant()
    }));
    const opened = await openServer(collaboration);
    resource = { ...opened, collaboration };
    const connect = async () => {
      const socket = await openSocket(`${opened.url}/${roomName}`);
      sockets.push(socket);
      return socket;
    };
    const client = createDiagram();
    documents.push(client);
    const socket = await connect();
    const send = async (connection: WebSocket, name: string) => {
      if (client.diagram.name !== name) {
        UnitOfWork.execute(client.diagram, uow => client.diagram.setName(name, uow));
      }
      connection.send(writeUpdate(Y.encodeStateAsUpdate(client.doc)));
      await expectRoomName(connection, name);
    };
    return { connect, send, socket };
  };

  afterEach(async () => {
    try {
      for (const socket of sockets.splice(0)) socket.terminate();
      if (resource) await closeServer(resource.server, resource.collaboration);
    } finally {
      resource = undefined;
      for (const { document, doc } of documents.splice(0)) {
        document.release();
        doc.destroy();
      }
      vi.useRealTimers();
    }
  });

  it('saves the first pending diagram before the debounce fires', async () => {
    const saved = Promise.withResolvers<void>();
    const writer = vi.fn<AutoSaveWriter>(async () => saved.resolve());
    const { connect, send, socket } = await start(writer);

    await send(socket, 'First edit');
    expect(writer).not.toHaveBeenCalled();
    await disconnect(socket);
    await saved.promise;

    expect(writer.mock.calls.map(([path, content]) => [path, savedName(content)])).toEqual([
      [roomName, 'First edit']
    ]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(writer).toHaveBeenCalledTimes(1);
    expect(await readRoom(await connect())).toEqual({});
  });

  it('saves a newer pending edit when there is already a debounced snapshot', async () => {
    const saved = Promise.withResolvers<void>();
    const writer = vi.fn<AutoSaveWriter>(async path => {
      if (path === roomName) saved.resolve();
    });
    const { send, socket } = await start(writer);

    await send(socket, 'Earlier snapshot');
    await vi.advanceTimersByTimeAsync(2000);
    await send(socket, 'Latest edit');
    await disconnect(socket);
    await saved.promise;

    expect(writer.mock.calls.map(([path, content]) => [path, savedName(content)])).toEqual([
      [tempPath, 'Earlier snapshot'],
      [roomName, 'Latest edit']
    ]);
  });

  it('orders writes and keeps the room available when a client reconnects during the final save', async () => {
    const earlierWrite = Promise.withResolvers<void>();
    const finalWriteStarted = Promise.withResolvers<void>();
    const finalWrite = Promise.withResolvers<void>();
    const latestWrite = Promise.withResolvers<void>();
    const persisted: string[] = [];
    const writer = vi.fn<AutoSaveWriter>(async (_path, content) => {
      const name = savedName(content);
      if (name === 'Earlier snapshot') await earlierWrite.promise;
      if (name === 'Before reconnect') {
        finalWriteStarted.resolve();
        await finalWrite.promise;
      }
      persisted.push(name);
      if (name === 'After reconnect') latestWrite.resolve();
    });
    const { connect, send, socket } = await start(writer, () => roomName);

    try {
      await send(socket, 'Earlier snapshot');
      await vi.advanceTimersByTimeAsync(2000);
      expect(writer).toHaveBeenCalledTimes(1);
      await send(socket, 'Before reconnect');
      await disconnect(socket);
      expect(writer).toHaveBeenCalledTimes(1);

      earlierWrite.resolve();
      await finalWriteStarted.promise;
      const reconnected = await connect();
      await expectRoomName(reconnected, 'Before reconnect');
      await send(reconnected, 'After reconnect');
      await disconnect(reconnected);

      finalWrite.resolve();
      await latestWrite.promise;
      expect(persisted).toEqual(['Earlier snapshot', 'Before reconnect', 'After reconnect']);
      expect(await readRoom(await connect())).toEqual({});
    } finally {
      earlierWrite.resolve();
      finalWrite.resolve();
    }
  });

  it('retries a failed final write on the periodic autosave interval', async () => {
    const failed = Promise.withResolvers<void>();
    const writer = vi.fn<AutoSaveWriter>(async () => {});
    writer.mockImplementationOnce(async () => {
      failed.resolve();
      throw new Error('Temporary storage failure');
    });
    const { connect, send, socket } = await start(writer);

    await send(socket, 'Pending edit');
    await disconnect(socket);
    await failed.promise;
    expect(writer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

    expect(writer.mock.calls.map(([path, content]) => [path, savedName(content)])).toEqual([
      [roomName, 'Pending edit'],
      [roomName, 'Pending edit']
    ]);
    expect(await readRoom(await connect())).toEqual({});
  });
});
