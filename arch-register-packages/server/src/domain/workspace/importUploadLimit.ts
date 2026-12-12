import { assertBodySize, HTTPError, type H3Event } from 'h3';
import { API_PREFIXES } from '../../constants';
import { formatMegabytes } from './importLimits';

const IMPORT_PARSE_PATH = new RegExp(`^${API_PREFIXES.application}/[^/]+/import/parse/?$`);

// Allowance for the multipart boundaries and headers that surround the uploaded file
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

export const importUploadTooLargeError = (maxUploadBytes: number) =>
  new HTTPError({
    status: 413,
    message: `Import file exceeds the maximum allowed size of ${formatMegabytes(maxUploadBytes)}`
  });

/**
 * Limits the size of workspace import uploads before the multipart body is parsed. The hooks are
 * meant to be passed to createOrpcHandler.
 */
export const createImportUploadLimit = (maxUploadBytes: number) => {
  const bufferedRequests = new WeakMap<H3Event, Request>();

  return {
    beforeHandle: async (event: H3Event) => {
      if (event.req.method !== 'POST' || !IMPORT_PARSE_PATH.test(event.url.pathname)) return;

      let body: ArrayBuffer;
      try {
        await assertBodySize(event, maxUploadBytes + MULTIPART_OVERHEAD_BYTES);
        // Reading the body here also covers requests without a Content-Length header
        body = await event.req.arrayBuffer();
      } catch (error) {
        if (HTTPError.isError(error) && error.status === 413) {
          throw importUploadTooLargeError(maxUploadBytes);
        }
        throw error;
      }

      // Rebuilt since h3's limited request does not keep the multipart boundary for formData()
      bufferedRequests.set(
        event,
        new Request(event.req.url, {
          method: event.req.method,
          headers: event.req.headers,
          body
        })
      );
    },
    request: (event: H3Event): Request => bufferedRequests.get(event) ?? event.req
  };
};
