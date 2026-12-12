import { H3 } from 'h3';
import { describe, expect, it } from 'vitest';
import { createImportUploadLimit } from './importUploadLimit';

const MAX_UPLOAD_BYTES = 1024 * 1024;
const PARSE_URL = 'http://localhost/api/application/v1/ws/import/parse';

const createApp = () => {
  const limit = createImportUploadLimit(MAX_UPLOAD_BYTES);
  const app = new H3();
  app.use(async event => {
    await limit.beforeHandle(event);
    const formData = await limit.request(event).formData();
    const file = formData.get('file') as File;
    return { size: file.size };
  });
  return app;
};

const encodeUpload = async (size: number) => {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(size)]), 'export.zip');
  const encoded = new Response(form);
  return {
    contentType: encoded.headers.get('content-type')!,
    bytes: new Uint8Array(await encoded.arrayBuffer())
  };
};

const multipartRequest = async (url: string, size: number) => {
  const { contentType, bytes } = await encodeUpload(size);
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': contentType, 'content-length': String(bytes.byteLength) },
    body: bytes
  });
};

// Sends the body as a stream, without a Content-Length header
const chunkedRequest = async (url: string, size: number) => {
  const { contentType, bytes } = await encodeUpload(size);
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: new ReadableStream({
      start: controller => {
        controller.enqueue(bytes);
        controller.close();
      }
    }),
    duplex: 'half'
  } as RequestInit & { duplex: 'half' });
};

describe('createImportUploadLimit', () => {
  it('passes on an upload within the limit', async () => {
    const response = await createApp().fetch(await multipartRequest(PARSE_URL, 1000));

    await expect(response.json()).resolves.toEqual({ size: 1000 });
  });

  it('passes on a chunked upload within the limit', async () => {
    const response = await createApp().fetch(await chunkedRequest(PARSE_URL, 1000));

    await expect(response.json()).resolves.toEqual({ size: 1000 });
  });

  it.each([
    ['with a Content-Length header', () => multipartRequest(PARSE_URL, 3 * MAX_UPLOAD_BYTES)],
    ['without a Content-Length header', () => chunkedRequest(PARSE_URL, 3 * MAX_UPLOAD_BYTES)]
  ])('rejects an oversized upload %s', async (_, createRequest) => {
    const response = await createApp().fetch(await createRequest());

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({
      message: 'Import file exceeds the maximum allowed size of 1 MB'
    });
  });

  it('does not limit other import routes', async () => {
    const url = 'http://localhost/api/application/v1/ws/entities/import/parse';

    const response = await createApp().fetch(await multipartRequest(url, 3 * MAX_UPLOAD_BYTES));

    await expect(response.json()).resolves.toEqual({ size: 3 * MAX_UPLOAD_BYTES });
  });
});
