/**
 * Where files (#24) are kept: an S3-compatible bucket (R2, S3) in production, a folder on disk in
 * development. Files never pass through the API: browsers upload them and download them with
 * URLs signed for one object, one way, for a short while. Keys are made of ids alone
 * (`assetKey`).
 */

/** What to sign an upload for: exactly this object, this type and this many bytes. */
export interface UploadTarget {
  readonly key: string;
  readonly contentType: string;
  readonly size: number;
  readonly expiresAt: Date;
}

/** An upload the client sends to storage itself. */
export interface SignedUpload {
  readonly method: 'PUT';
  readonly url: string;
  /** Headers to send as they are: the URL is signed for them. */
  readonly headers: Readonly<Record<string, string>>;
  readonly expiresAt: Date;
}

/** What to sign a download for: the object, and the headers it is served with. */
export interface DownloadTarget {
  readonly key: string;
  readonly contentType: string;
  /** Always an attachment (`attachmentDisposition`), so browsers save it rather than show it. */
  readonly contentDisposition: string;
  readonly expiresAt: Date;
}

/** What storage holds under a key. */
export interface ObjectInfo {
  readonly size: number;
  /** As it was uploaded with. */
  readonly contentType: string;
}

/**
 * An object store. Its methods reject with `ExternalService` (`storage_unavailable`) when the
 * store cannot be reached.
 */
export interface ObjectStorage {
  /** A URL to upload the object to with one PUT, until `expiresAt`. */
  signUpload(target: UploadTarget): Promise<SignedUpload>;
  /** A URL to download the object from, until `expiresAt`. */
  signDownload(target: DownloadTarget): Promise<string>;
  /** What is stored under `key`, or null for nothing. */
  stat(key: string): Promise<ObjectInfo | null>;
  /** Up to `bytes` bytes from the object's start; empty when there is no object. */
  readStart(key: string, bytes: number): Promise<Uint8Array>;
  /** Deletes the object. Deleting one that is not there is fine. */
  delete(key: string): Promise<void>;
}

/** An upload as the API received it at one of the local driver's signed URLs. */
export interface IncomingUpload {
  readonly contentType: string | null;
  /** From `Content-Length`; null when the request did not say. */
  readonly contentLength: number | null;
  readonly body: ReadableStream<Uint8Array> | null;
}

/** A stored object, to send back for one of the local driver's signed download URLs. */
export interface OutgoingObject {
  readonly body: ReadableStream<Uint8Array>;
  readonly size: number;
  readonly contentType: string;
  readonly contentDisposition: string;
}

/**
 * The local driver's signed URLs point at the API itself (`PUT /api/v1/uploads/{token}` and
 * `GET /api/v1/downloads/{token}`), which hands them here. S3 serves its own.
 */
export interface LocalObjectEndpoints {
  /**
   * Stores an upload sent to a signed URL.
   *
   * @throws Forbidden `url_invalid`, `url_expired` or `upload_headers_mismatch`
   */
  receive(token: string, upload: IncomingUpload): Promise<void>;
  /**
   * The object a signed download URL names.
   *
   * @throws Forbidden `url_invalid` or `url_expired`
   * @throws NotFound `object_not_found`
   */
  open(token: string): Promise<OutgoingObject>;
}
