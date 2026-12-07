import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Clock } from '../ports/clock.js';

export interface FakeS3Options {
  readonly bucket: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Presigned URLs expire by its time. */
  readonly clock: Clock;
}

interface StoredObject {
  readonly body: Buffer;
  readonly contentType: string;
}

/** An S3 error, as S3 words it. */
class S3Error extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const ALGORITHM = 'AWS4-HMAC-SHA256';

function sha256(data: string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

/** RFC 3986 encoding, as Signature Version 4 wants it. */
function encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** A query string's pairs, decoded, in the order sent. */
function queryPairs(query: string): [string, string][] {
  if (query === '') return [];
  return query.split('&').map((pair) => {
    const equals = pair.indexOf('=');
    const name = equals === -1 ? pair : pair.slice(0, equals);
    const value = equals === -1 ? '' : pair.slice(equals + 1);
    return [decodeURIComponent(name), decodeURIComponent(value)];
  });
}

/** `20260301T090000Z` as a date. */
function parseAmzDate(value: string): Date {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (match === null) throw new S3Error(403, 'AccessDenied', 'X-Amz-Date is not valid.');
  const [, year, month, day, hour, minute, second] = match;
  return new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
}

/** What a request says about its signature, from its query string or its header. */
interface Signed {
  readonly credential: string;
  readonly amzDate: string;
  readonly signedHeaders: readonly string[];
  readonly signature: string;
  readonly payloadHash: string;
  /** The pairs the signature covers. */
  readonly query: readonly [string, string][];
}

/**
 * Enough of S3 to test against, over HTTP on localhost: PUT, HEAD, GET (with a range) and DELETE
 * of the objects of one bucket, addressed in the path. Every request must be signed with
 * Signature Version 4, in its query string (a presigned URL) or its `Authorization` header, and
 * is checked as S3 checks it: a URL signed for one object, type or size works for no other, and
 * not once expired. The time of header-signed requests is not checked.
 */
export class FakeS3 {
  readonly objects = new Map<string, StoredObject>();
  readonly #options: FakeS3Options;
  readonly #server: Server;
  #url = '';

  private constructor(options: FakeS3Options) {
    this.#options = options;
    this.#server = createServer((request, response) => {
      void this.#handle(request, response);
    });
  }

  static async start(options: FakeS3Options): Promise<FakeS3> {
    const fake = new FakeS3(options);
    await new Promise<void>((resolve) => fake.#server.listen(0, '127.0.0.1', resolve));
    const { port } = fake.#server.address() as AddressInfo;
    fake.#url = `http://127.0.0.1:${port}`;
    return fake;
  }

  /** Where to point the S3 client, path-style. */
  get url(): string {
    return this.#url;
  }

  stop(): Promise<void> {
    this.#server.closeAllConnections();
    return new Promise((resolve, reject) => {
      this.#server.close((error) => (error ? reject(error) : resolve()));
    });
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => resolve(Buffer.concat(chunks)));
      request.on('error', reject);
    });
    try {
      const target = request.url ?? '/';
      const question = target.indexOf('?');
      const path = question === -1 ? target : target.slice(0, question);
      const query = question === -1 ? '' : target.slice(question + 1);
      this.#authenticate(request, path, query);
      const [bucket, ...rest] = path.slice(1).split('/');
      if (bucket !== this.#options.bucket) {
        throw new S3Error(404, 'NoSuchBucket', 'The bucket does not exist.');
      }
      const key = rest.map((part) => decodeURIComponent(part)).join('/');
      this.#serve(request, response, key, new Map(queryPairs(query)), body);
    } catch (error) {
      if (!(error instanceof S3Error)) {
        response.writeHead(500);
        response.end(String(error));
        return;
      }
      response.writeHead(error.status, { 'content-type': 'application/xml' });
      response.end(
        request.method === 'HEAD'
          ? undefined
          : `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${error.code}</Code>` +
              `<Message>${error.message}</Message></Error>`,
      );
    }
  }

  #serve(
    request: IncomingMessage,
    response: ServerResponse,
    key: string,
    query: ReadonlyMap<string, string>,
    body: Buffer,
  ): void {
    const object = this.objects.get(key);
    switch (request.method ?? '') {
      case 'PUT': {
        const contentType = request.headers['content-type'] ?? 'binary/octet-stream';
        this.objects.set(key, { body, contentType });
        response.writeHead(200, { etag: `"${createHash('md5').update(body).digest('hex')}"` });
        response.end();
        return;
      }
      case 'HEAD':
      case 'GET': {
        if (object === undefined) throw new S3Error(404, 'NoSuchKey', 'The key does not exist.');
        const headers: Record<string, string> = {
          'content-type': query.get('response-content-type') ?? object.contentType,
          'last-modified': new Date(0).toUTCString(),
        };
        const disposition = query.get('response-content-disposition');
        if (disposition !== undefined) headers['content-disposition'] = disposition;
        const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
        if (range === null) {
          response.writeHead(200, { ...headers, 'content-length': object.body.length });
          response.end(request.method === 'GET' ? object.body : undefined);
          return;
        }
        const start = Number(range[1]);
        if (start >= object.body.length) {
          throw new S3Error(416, 'InvalidRange', 'The range is not satisfiable.');
        }
        const end = Math.min(Number(range[2]), object.body.length - 1);
        const part = object.body.subarray(start, end + 1);
        response.writeHead(206, {
          ...headers,
          'content-length': part.length,
          'content-range': `bytes ${start}-${end}/${object.body.length}`,
        });
        response.end(request.method === 'GET' ? part : undefined);
        return;
      }
      case 'DELETE':
        this.objects.delete(key);
        response.writeHead(204);
        response.end();
        return;
      default:
        throw new S3Error(405, 'MethodNotAllowed', 'The method is not allowed.');
    }
  }

  /** @throws S3Error unless the request carries a valid signature by our one key */
  #authenticate(request: IncomingMessage, path: string, query: string): void {
    const signed = this.#signedPart(request, query);
    const [accessKeyId, date, region, service, terminator] = signed.credential.split('/');
    if (accessKeyId !== this.#options.accessKeyId) {
      throw new S3Error(403, 'InvalidAccessKeyId', 'The access key does not exist.');
    }
    if (
      region !== this.#options.region ||
      service !== 's3' ||
      terminator !== 'aws4_request' ||
      date !== signed.amzDate.slice(0, 8) ||
      !signed.signedHeaders.includes('host')
    ) {
      throw new S3Error(403, 'AuthorizationQueryParametersError', 'The credential is not valid.');
    }
    const headers = signed.signedHeaders.map((name) => {
      const value = request.headers[name];
      const text = Array.isArray(value) ? value.join(',') : (value ?? '');
      return `${name}:${text.trim().replace(/\s+/g, ' ')}\n`;
    });
    const canonicalQuery = signed.query
      .map(([name, value]) => [encode(name), encode(value)] as const)
      .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
      .map(([name, value]) => `${name}=${value}`)
      .join('&');
    const canonicalRequest = [
      request.method,
      path,
      canonicalQuery,
      headers.join(''),
      signed.signedHeaders.join(';'),
      signed.payloadHash,
    ].join('\n');
    const scope = `${date}/${region}/s3/aws4_request`;
    const stringToSign = [ALGORITHM, signed.amzDate, scope, sha256(canonicalRequest)].join('\n');
    const key = hmac(
      hmac(hmac(hmac(`AWS4${this.#options.secretAccessKey}`, date), region), 's3'),
      'aws4_request',
    );
    const expected = Buffer.from(hmac(key, stringToSign).toString('hex'));
    const given = Buffer.from(signed.signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new S3Error(403, 'SignatureDoesNotMatch', 'The signature does not match.');
    }
  }

  #signedPart(request: IncomingMessage, query: string): Signed {
    const pairs = queryPairs(query);
    const params = new Map(pairs);
    if (params.has('X-Amz-Algorithm')) {
      const expires = Number(params.get('X-Amz-Expires'));
      const amzDate = params.get('X-Amz-Date') ?? '';
      if (params.get('X-Amz-Algorithm') !== ALGORITHM || !(expires >= 1 && expires <= 604_800)) {
        throw new S3Error(403, 'AuthorizationQueryParametersError', 'The query is not valid.');
      }
      const expiresAt = parseAmzDate(amzDate).getTime() + expires * 1_000;
      if (this.#options.clock.now().getTime() > expiresAt) {
        throw new S3Error(403, 'AccessDenied', 'Request has expired');
      }
      return {
        credential: params.get('X-Amz-Credential') ?? '',
        amzDate,
        signedHeaders: (params.get('X-Amz-SignedHeaders') ?? '').split(';'),
        signature: params.get('X-Amz-Signature') ?? '',
        payloadHash: 'UNSIGNED-PAYLOAD',
        query: pairs.filter(([name]) => name !== 'X-Amz-Signature'),
      };
    }
    const authorization = request.headers.authorization ?? '';
    const match =
      /^AWS4-HMAC-SHA256 Credential=([^,]+), ?SignedHeaders=([^,]+), ?Signature=([0-9a-f]+)$/.exec(
        authorization,
      );
    const amzDate = request.headers['x-amz-date'];
    const payloadHash = request.headers['x-amz-content-sha256'];
    if (match === null || typeof amzDate !== 'string' || typeof payloadHash !== 'string') {
      throw new S3Error(403, 'AccessDenied', 'The request is not signed.');
    }
    parseAmzDate(amzDate);
    return {
      credential: match[1]!,
      amzDate,
      signedHeaders: match[2]!.split(';'),
      signature: match[3]!,
      payloadHash,
      query: pairs,
    };
  }
}
