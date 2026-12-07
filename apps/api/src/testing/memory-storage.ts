import { randomBytes } from 'node:crypto';
import { ExternalService, Forbidden, NotFound } from '../domain/errors.js';
import type { Clock } from '../ports/clock.js';
import type {
  DownloadTarget,
  IncomingUpload,
  LocalObjectEndpoints,
  ObjectInfo,
  ObjectStorage,
  OutgoingObject,
  SignedUpload,
  UploadTarget,
} from '../ports/storage.js';

interface StoredObject {
  readonly body: Uint8Array;
  readonly contentType: string;
}

/** What a signed URL allows, remembered under its token. */
type Grant =
  | {
      readonly method: 'put';
      readonly key: string;
      readonly contentType: string;
      readonly size: number;
      readonly expiresAt: Date;
    }
  | {
      readonly method: 'get';
      readonly key: string;
      readonly contentType: string;
      readonly contentDisposition: string;
      readonly expiresAt: Date;
    };

export interface MemoryObjectStorageOptions {
  /** The API's public URL: the signed URLs are its own, as the local driver's are. */
  readonly publicUrl: string;
  /** Signed URLs expire by its time. */
  readonly clock: Clock;
}

function urlInvalid(): Forbidden {
  return new Forbidden('url_invalid', 'This link is not valid. Ask for a new one.');
}

function headersMismatch(message: string): Forbidden {
  return new Forbidden('upload_headers_mismatch', message);
}

/**
 * Object storage in memory, for tests: what `LocalObjectStorage` does on disk, refusing what it
 * refuses (it passes the same contract), with URLs on the API's own upload and download routes.
 * Its tokens are random and remembered rather than signed. Set `outage` to make every call fail
 * as an unreachable store does.
 */
export class MemoryObjectStorage implements ObjectStorage, LocalObjectEndpoints {
  readonly objects = new Map<string, StoredObject>();
  /** When true, every call rejects with `storage_unavailable`. */
  outage = false;
  readonly #grants = new Map<string, Grant>();
  readonly #publicUrl: string;
  readonly #clock: Clock;

  constructor(options: MemoryObjectStorageOptions) {
    this.#publicUrl = options.publicUrl.replace(/\/+$/, '');
    this.#clock = options.clock;
  }

  signUpload(target: UploadTarget): Promise<SignedUpload> {
    return this.#run(() => {
      const token = this.#grant({ method: 'put', ...target });
      return {
        method: 'PUT',
        url: `${this.#publicUrl}/api/v1/uploads/${token}`,
        headers: { 'Content-Type': target.contentType },
        expiresAt: target.expiresAt,
      };
    });
  }

  signDownload(target: DownloadTarget): Promise<string> {
    return this.#run(() => {
      const token = this.#grant({ method: 'get', ...target });
      return `${this.#publicUrl}/api/v1/downloads/${token}`;
    });
  }

  stat(key: string): Promise<ObjectInfo | null> {
    return this.#run(() => {
      const object = this.objects.get(key);
      return object === undefined
        ? null
        : { size: object.body.length, contentType: object.contentType };
    });
  }

  readStart(key: string, bytes: number): Promise<Uint8Array> {
    return this.#run(() => this.objects.get(key)?.body.slice(0, bytes) ?? new Uint8Array());
  }

  delete(key: string): Promise<void> {
    return this.#run(() => {
      this.objects.delete(key);
    });
  }

  async receive(token: string, upload: IncomingUpload): Promise<void> {
    const grant = await this.#run(() => this.#verify(token, 'put'));
    if (grant.method !== 'put') throw urlInvalid();
    if (upload.contentType?.trim() !== grant.contentType) {
      throw headersMismatch(`Send the file with Content-Type: ${grant.contentType}.`);
    }
    if (upload.contentLength !== grant.size) {
      throw headersMismatch(`Send the file's ${grant.size} bytes, with Content-Length.`);
    }
    const body =
      upload.body === null
        ? new Uint8Array()
        : new Uint8Array(await new Response(upload.body).arrayBuffer());
    if (body.length !== grant.size) throw headersMismatch(`Send exactly ${grant.size} bytes.`);
    this.objects.set(grant.key, { body, contentType: grant.contentType });
  }

  async open(token: string): Promise<OutgoingObject> {
    const grant = await this.#run(() => this.#verify(token, 'get'));
    if (grant.method !== 'get') throw urlInvalid();
    const object = this.objects.get(grant.key);
    if (object === undefined)
      throw new NotFound('object_not_found', 'This file is no longer here.');
    return {
      body: new Response(object.body.slice()).body!,
      size: object.body.length,
      contentType: grant.contentType,
      contentDisposition: grant.contentDisposition,
    };
  }

  /**
   * Sends `body` to a signed upload URL as a browser would, with the URL's headers and any
   * `headers` given over them.
   *
   * @throws Forbidden as `receive` does
   */
  upload(
    signed: SignedUpload,
    body: Uint8Array,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<void> {
    const sent = new Headers({ ...signed.headers, ...headers });
    return this.receive(this.#tokenOf(signed.url, 'uploads'), {
      contentType: sent.get('content-type'),
      contentLength: body.length,
      body: new Response(body.slice()).body,
    });
  }

  /**
   * What a signed download URL serves.
   *
   * @throws Forbidden or NotFound as `open` does
   */
  async download(url: string): Promise<{
    readonly body: Uint8Array;
    readonly contentType: string;
    readonly contentDisposition: string;
  }> {
    const object = await this.open(this.#tokenOf(url, 'downloads'));
    return {
      body: new Uint8Array(await new Response(object.body).arrayBuffer()),
      contentType: object.contentType,
      contentDisposition: object.contentDisposition,
    };
  }

  #grant(grant: Grant): string {
    const token = randomBytes(18).toString('base64url');
    this.#grants.set(token, grant);
    return token;
  }

  #verify(token: string, method: Grant['method']): Grant {
    const grant = this.#grants.get(token);
    if (grant?.method !== method) throw urlInvalid();
    if (grant.expiresAt.getTime() <= this.#clock.now().getTime()) {
      throw new Forbidden('url_expired', 'This link expired. Ask for a new one.');
    }
    return grant;
  }

  /** @throws Forbidden `url_invalid` for a URL that is not one of this store's */
  #tokenOf(url: string, route: 'uploads' | 'downloads'): string {
    const prefix = `${this.#publicUrl}/api/v1/${route}/`;
    if (!url.startsWith(prefix)) throw urlInvalid();
    return url.slice(prefix.length);
  }

  async #run<T>(work: () => T): Promise<T> {
    await Promise.resolve();
    if (this.outage) {
      throw new ExternalService(
        'storage',
        'storage_unavailable',
        'File storage is not available right now. Try again shortly.',
      );
    }
    return work();
  }
}
