import { Unavailable } from '../domain/errors.js';
import type { ObjectInfo, ObjectStorage, SignedUpload } from '../ports/storage.js';

/** What a server without file storage answers when asked to keep or serve a file. */
export function storageNotConfigured(): Unavailable {
  return new Unavailable(
    'storage_not_configured',
    'This server has no file storage, so it takes no uploads. Links still work.',
  );
}

/**
 * No file storage (`STORAGE_DRIVER=none`, #32), for a deployment with no bucket yet: uploading or
 * downloading a file is a 503 `storage_not_configured`, while links, which need no storage, still
 * work. Deleting is refused too: a server moved from a bucket to none keeps the keys of the files
 * people deleted, and the cleanup job deletes them once a bucket is back, rather than forgetting
 * objects that are still stored.
 */
export class NoObjectStorage implements ObjectStorage {
  signUpload(): Promise<SignedUpload> {
    return Promise.reject(storageNotConfigured());
  }

  signDownload(): Promise<string> {
    return Promise.reject(storageNotConfigured());
  }

  stat(): Promise<ObjectInfo | null> {
    return Promise.reject(storageNotConfigured());
  }

  readStart(): Promise<Uint8Array> {
    return Promise.reject(storageNotConfigured());
  }

  delete(): Promise<void> {
    return Promise.reject(storageNotConfigured());
  }
}
