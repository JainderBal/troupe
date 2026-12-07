import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ExternalService } from '../domain/errors.js';
import type { Clock } from '../ports/clock.js';
import type {
  DownloadTarget,
  ObjectInfo,
  ObjectStorage,
  SignedUpload,
  UploadTarget,
} from '../ports/storage.js';

export interface S3ObjectStorageOptions {
  /** An S3-compatible endpoint, such as R2's; null for AWS itself. */
  readonly endpoint: string | null;
  /** `auto` for R2. */
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Address the bucket in the path rather than the host name (MinIO, some proxies). */
  readonly forcePathStyle: boolean;
  /** Signed URLs count their lifetime from its time. */
  readonly clock: Clock;
}

/** The HTTP status of a failed S3 call, if it got that far. */
function statusOf(error: unknown): number | undefined {
  const metadata = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata;
  return metadata?.httpStatusCode;
}

function unavailable(error: unknown): ExternalService {
  return new ExternalService(
    'storage',
    'storage_unavailable',
    'File storage is not available right now. Try again shortly.',
    { cause: error },
  );
}

/**
 * Objects in an S3-compatible bucket: R2 or S3. Browsers upload and download directly with
 * presigned URLs. An upload URL is signed for its object's Content-Type and Content-Length, so
 * storage itself refuses any other file than the one announced; a download URL makes storage
 * serve the object as an attachment, whatever type it is.
 *
 * The bucket needs CORS allowing the web app's origin to PUT with `Content-Type`.
 */
export class S3ObjectStorage implements ObjectStorage {
  readonly #client: S3Client;
  readonly #bucket: string;
  readonly #clock: Clock;

  constructor(options: S3ObjectStorageOptions) {
    this.#client = new S3Client({
      region: options.region,
      endpoint: options.endpoint ?? undefined,
      forcePathStyle: options.forcePathStyle,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
      // Checksums only where S3 requires them: S3-compatible stores such as R2 refuse the ones
      // the SDK would otherwise add, and a presigned upload must not be signed for an empty body.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      maxAttempts: 3,
    });
    this.#bucket = options.bucket;
    this.#clock = options.clock;
  }

  async signUpload(target: UploadTarget): Promise<SignedUpload> {
    const command = new PutObjectCommand({
      Bucket: this.#bucket,
      Key: target.key,
      ContentType: target.contentType,
      ContentLength: target.size,
    });
    // The presigner leaves Content-Type unsigned unless told otherwise.
    const url = await this.#sign(command, target.expiresAt, ['content-type', 'content-length']);
    return {
      method: 'PUT',
      url,
      headers: { 'Content-Type': target.contentType },
      expiresAt: target.expiresAt,
    };
  }

  signDownload(target: DownloadTarget): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.#bucket,
      Key: target.key,
      ResponseContentType: target.contentType,
      ResponseContentDisposition: target.contentDisposition,
    });
    return this.#sign(command, target.expiresAt, []);
  }

  async stat(key: string): Promise<ObjectInfo | null> {
    try {
      const head = await this.#client.send(
        new HeadObjectCommand({ Bucket: this.#bucket, Key: key }),
      );
      return { size: head.ContentLength ?? 0, contentType: head.ContentType ?? '' };
    } catch (error) {
      if (statusOf(error) === 404) return null;
      throw unavailable(error);
    }
  }

  async readStart(key: string, bytes: number): Promise<Uint8Array> {
    try {
      const object = await this.#client.send(
        new GetObjectCommand({ Bucket: this.#bucket, Key: key, Range: `bytes=0-${bytes - 1}` }),
      );
      return object.Body === undefined
        ? new Uint8Array()
        : await object.Body.transformToByteArray();
    } catch (error) {
      // 416: an empty object has no first byte to read.
      const status = statusOf(error);
      if (status === 404 || status === 416) return new Uint8Array();
      throw unavailable(error);
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await this.#client.send(new DeleteObjectCommand({ Bucket: this.#bucket, Key: key }));
    } catch (error) {
      if (statusOf(error) === 404) return;
      throw unavailable(error);
    }
  }

  /** Stops the client's connections. */
  close(): void {
    this.#client.destroy();
  }

  async #sign(
    command: PutObjectCommand | GetObjectCommand,
    expiresAt: Date,
    signedHeaders: readonly string[],
  ): Promise<string> {
    const now = this.#clock.now();
    const expiresIn = Math.max(1, Math.floor((expiresAt.getTime() - now.getTime()) / 1_000));
    try {
      return await getSignedUrl(this.#client, command, {
        expiresIn,
        signingDate: now,
        signableHeaders: new Set(signedHeaders),
      });
    } catch (error) {
      throw unavailable(error);
    }
  }
}
