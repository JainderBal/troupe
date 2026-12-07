import { DomainError } from '../../src/domain/errors.js';
import type {
  LocalObjectEndpoints,
  ObjectStorage,
  OutgoingObject,
} from '../../src/ports/storage.js';
import type { FixedClock } from '../../src/testing/fixed-clock.js';
import type { StorageHarness, StorageResponse } from './object-storage.contract.js';

/** The token at the end of one of the API's signed URLs. */
export function tokenOf(url: string): string {
  return url.slice(url.lastIndexOf('/') + 1);
}

/** What the API's routes answer when the store refuses. */
function refused(error: unknown): StorageResponse {
  if (!(error instanceof DomainError)) throw error;
  const status = { forbidden: 403, not_found: 404 }[error.kind as string];
  if (status === undefined) throw error;
  return { status, headers: new Headers(), body: new Uint8Array() };
}

async function served(object: OutgoingObject): Promise<StorageResponse> {
  return {
    status: 200,
    headers: new Headers({
      'content-type': object.contentType,
      'content-disposition': object.contentDisposition,
    }),
    body: new Uint8Array(await new Response(object.body).arrayBuffer()),
  };
}

/**
 * The contract's harness for a store whose signed URLs are the API's own: requests to them go to
 * its endpoints, as the API's upload and download routes pass them on.
 */
export function throughApi(
  storage: ObjectStorage & LocalObjectEndpoints,
  clock: FixedClock,
): StorageHarness {
  return {
    storage,
    clock,
    async upload(signed, body, headers = {}) {
      const sent = new Headers({ ...signed.headers, ...headers });
      try {
        await storage.receive(tokenOf(signed.url), {
          contentType: sent.get('content-type'),
          contentLength: body.length,
          body: new Response(body).body,
        });
        return { status: 200, headers: new Headers(), body: new Uint8Array() };
      } catch (error) {
        return refused(error);
      }
    },
    async download(url) {
      try {
        return await served(await storage.open(tokenOf(url)));
      } catch (error) {
        return refused(error);
      }
    },
  };
}
