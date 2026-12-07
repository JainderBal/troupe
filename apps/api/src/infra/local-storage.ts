import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { DomainError, ExternalService, Forbidden, NotFound } from '../domain/errors.js';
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

/** Keys are ids and lowercase words between slashes: never `..`, never absolute. */
const KEY = /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/;

/** What a signed URL allows, signed with the store's secret. */
const ClaimsSchema = z.discriminatedUnion('m', [
  z.strictObject({
    m: z.literal('put'),
    k: z.string().regex(KEY),
    t: z.string(),
    s: z.number().int().positive(),
    e: z.number().int(),
  }),
  z.strictObject({
    m: z.literal('get'),
    k: z.string().regex(KEY),
    t: z.string(),
    d: z.string(),
    e: z.number().int(),
  }),
]);
type Claims = z.infer<typeof ClaimsSchema>;

const MetadataSchema = z.object({ contentType: z.string() });

export interface LocalObjectStorageOptions {
  /** The folder objects are kept in, made when first needed. */
  readonly dir: string;
  /** This API's public URL: the signed URLs are its own. */
  readonly publicUrl: string;
  readonly clock: Clock;
  /**
   * Signs the URLs. Random unless given, so they work as long as this process runs: the local
   * driver is for one development server, never for several instances.
   */
  readonly secret?: Uint8Array;
}

function urlInvalid(): Forbidden {
  return new Forbidden('url_invalid', 'This link is not valid. Ask for a new one.');
}

function headersMismatch(message: string): Forbidden {
  return new Forbidden('upload_headers_mismatch', message);
}

function unavailable(error: unknown): ExternalService {
  return new ExternalService(
    'storage',
    'storage_unavailable',
    'File storage is not available right now. Try again shortly.',
    { cause: error },
  );
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

/**
 * Objects in a folder on this machine, for development: production refuses it (`config/env.ts`),
 * since a redeploy wipes the disk. Its signed URLs are the API's own (`LocalObjectEndpoints`),
 * carrying an HMAC-signed token that says what they allow and until when, as S3's do. Each
 * object sits at its key, with its content type beside it in `<key>.meta.json`.
 */
export class LocalObjectStorage implements ObjectStorage, LocalObjectEndpoints {
  readonly #root: string;
  readonly #publicUrl: string;
  readonly #clock: Clock;
  readonly #secret: Uint8Array;

  constructor(options: LocalObjectStorageOptions) {
    this.#root = path.resolve(options.dir);
    this.#publicUrl = options.publicUrl.replace(/\/+$/, '');
    this.#clock = options.clock;
    this.#secret = options.secret ?? randomBytes(32);
  }

  signUpload(target: UploadTarget): Promise<SignedUpload> {
    const token = this.#sign({
      m: 'put',
      k: this.#checked(target.key),
      t: target.contentType,
      s: target.size,
      e: target.expiresAt.getTime(),
    });
    return Promise.resolve({
      method: 'PUT',
      url: `${this.#publicUrl}/api/v1/uploads/${token}`,
      headers: { 'Content-Type': target.contentType },
      expiresAt: target.expiresAt,
    });
  }

  signDownload(target: DownloadTarget): Promise<string> {
    const token = this.#sign({
      m: 'get',
      k: this.#checked(target.key),
      t: target.contentType,
      d: target.contentDisposition,
      e: target.expiresAt.getTime(),
    });
    return Promise.resolve(`${this.#publicUrl}/api/v1/downloads/${token}`);
  }

  async stat(key: string): Promise<ObjectInfo | null> {
    const file = this.#path(key);
    try {
      const [info, metadata] = await Promise.all([
        stat(file),
        readFile(`${file}.meta.json`, 'utf8'),
      ]);
      const { contentType } = MetadataSchema.parse(JSON.parse(metadata));
      return { size: info.size, contentType };
    } catch (error) {
      if (isMissing(error)) return null;
      throw unavailable(error);
    }
  }

  async readStart(key: string, bytes: number): Promise<Uint8Array> {
    let handle;
    try {
      handle = await open(this.#path(key), 'r');
    } catch (error) {
      if (isMissing(error)) return new Uint8Array();
      throw unavailable(error);
    }
    try {
      const buffer = new Uint8Array(bytes);
      const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
      return buffer.slice(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  async delete(key: string): Promise<void> {
    const file = this.#path(key);
    try {
      await rm(file, { force: true });
      await rm(`${file}.meta.json`, { force: true });
    } catch (error) {
      throw unavailable(error);
    }
  }

  async receive(token: string, upload: IncomingUpload): Promise<void> {
    const claims = this.#verify(token, 'put');
    if (claims.m !== 'put') throw urlInvalid();
    if (upload.contentType?.trim() !== claims.t) {
      throw headersMismatch(`Send the file with Content-Type: ${claims.t}.`);
    }
    if (upload.contentLength !== claims.s) {
      throw headersMismatch(`Send the file's ${claims.s} bytes, with Content-Length.`);
    }
    const file = this.#path(claims.k);
    const partial = `${file}.${randomBytes(6).toString('hex')}.partial`;
    let received = 0;
    const counted = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        if (received > claims.s) done(headersMismatch(`Send exactly ${claims.s} bytes.`));
        else done(null, chunk);
      },
    });
    try {
      await mkdir(path.dirname(file), { recursive: true });
      const body = upload.body ?? new ReadableStream<Uint8Array>({ start: (c) => c.close() });
      await pipeline(Readable.fromWeb(body), counted, createWriteStream(partial, { flags: 'wx' }));
      if (received !== claims.s) throw headersMismatch(`Send exactly ${claims.s} bytes.`);
      await writeFile(`${file}.meta.json`, JSON.stringify({ contentType: claims.t }));
      await rename(partial, file);
    } catch (error) {
      await rm(partial, { force: true });
      throw error instanceof DomainError ? error : unavailable(error);
    }
  }

  async open(token: string): Promise<OutgoingObject> {
    const claims = this.#verify(token, 'get');
    if (claims.m !== 'get') throw urlInvalid();
    const file = this.#path(claims.k);
    try {
      const info = await stat(file);
      const stream = Readable.toWeb(createReadStream(file));
      return {
        body: stream as ReadableStream<Uint8Array>,
        size: info.size,
        contentType: claims.t,
        contentDisposition: claims.d,
      };
    } catch (error) {
      if (isMissing(error)) throw new NotFound('object_not_found', 'This file is no longer here.');
      throw unavailable(error);
    }
  }

  #sign(claims: Claims): string {
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${payload}.${this.#mac(payload).toString('base64url')}`;
  }

  #mac(payload: string): Buffer {
    return createHmac('sha256', this.#secret).update(payload).digest();
  }

  /**
   * The claims of a token this store signed, for the method it is used with, before it expires.
   *
   * @throws Forbidden `url_invalid` or `url_expired`
   */
  #verify(token: string, method: Claims['m']): Claims {
    const [payload, signature, ...rest] = token.split('.');
    if (payload === undefined || signature === undefined || rest.length > 0) throw urlInvalid();
    // Compared as written, not decoded: a decoder ignores the spare bits of the last character, so
    // several spellings would carry the same signature, and a token is valid in one only.
    const expected = Buffer.from(this.#mac(payload).toString('base64url'));
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw urlInvalid();
    let claims: Claims;
    try {
      claims = ClaimsSchema.parse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
    } catch {
      throw urlInvalid();
    }
    if (claims.m !== method) throw urlInvalid();
    if (claims.e <= this.#clock.now().getTime()) {
      throw new Forbidden('url_expired', 'This link expired. Ask for a new one.');
    }
    return claims;
  }

  /** @throws Error for a key no asset would have: a bug, never a request. */
  #checked(key: string): string {
    if (!KEY.test(key)) throw new Error(`Not a storage key: ${JSON.stringify(key)}`);
    return key;
  }

  #path(key: string): string {
    const file = path.join(this.#root, ...this.#checked(key).split('/'));
    if (!file.startsWith(this.#root + path.sep)) throw new Error(`Outside storage: ${key}`);
    return file;
  }
}
