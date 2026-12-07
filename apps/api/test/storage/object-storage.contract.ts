import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ObjectStorage, SignedUpload } from '../../src/ports/storage.js';
import type { FixedClock } from '../../src/testing/fixed-clock.js';

/** A response from storage, as a browser would see it. */
export interface StorageResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly body: Uint8Array;
}

export interface StorageHarness {
  readonly storage: ObjectStorage;
  /** The clock signed URLs are checked by: advance it to see them expire. */
  readonly clock: FixedClock;
  /** Sends `body` to a signed upload URL, with its headers and any `headers` given over them. */
  upload(
    signed: SignedUpload,
    body: Uint8Array,
    headers?: Readonly<Record<string, string>>,
  ): Promise<StorageResponse>;
  /** Opens a signed download URL. */
  download(url: string): Promise<StorageResponse>;
}

/** The contract every object store passes. `create` returns an empty store for each test. */
export function objectStorageContract(name: string, create: () => Promise<StorageHarness>): void {
  describe(`ObjectStorage contract (${name})`, () => {
    let harness: StorageHarness;
    let storage: ObjectStorage;
    let key: string;
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

    beforeEach(async () => {
      harness = await create();
      storage = harness.storage;
      key = `projects/${randomUUID()}/assets/${randomUUID()}`;
    });

    const inSeconds = (seconds: number) =>
      new Date(harness.clock.now().getTime() + seconds * 1_000);

    function signUpload(size = png.length, contentType = 'image/png') {
      return storage.signUpload({ key, contentType, size, expiresAt: inSeconds(900) });
    }

    function signDownload(expiresIn = 300) {
      return storage.signDownload({
        key,
        contentType: 'image/png',
        contentDisposition: `attachment; filename="cover.png"; filename*=UTF-8''cover.png`,
        expiresAt: inSeconds(expiresIn),
      });
    }

    it('stores what is sent to a signed upload URL', async () => {
      const signed = await signUpload();
      expect(signed).toMatchObject({
        method: 'PUT',
        headers: { 'Content-Type': 'image/png' },
        expiresAt: inSeconds(900),
      });
      expect(await storage.stat(key)).toBeNull();

      expect((await harness.upload(signed, png)).status).toBe(200);
      expect(await storage.stat(key)).toEqual({ size: png.length, contentType: 'image/png' });
      expect(await storage.readStart(key, 4)).toEqual(png.slice(0, 4));
      expect(await storage.readStart(key, 4_096)).toEqual(png);
    });

    it('reads nothing where nothing is stored', async () => {
      expect(await storage.stat(key)).toBeNull();
      expect(await storage.readStart(key, 16)).toEqual(new Uint8Array());
    });

    it('refuses an upload of another type or size than signed for', async () => {
      const signed = await signUpload();
      const refusals = [
        await harness.upload(signed, png, { 'Content-Type': 'text/html' }),
        await harness.upload(signed, png.slice(0, 8)),
        await harness.upload(signed, Uint8Array.from([...png, 0])),
      ];
      expect(refusals.map(({ status }) => status)).toEqual([403, 403, 403]);
      expect(await storage.stat(key)).toBeNull();
    });

    it('refuses an upload once its URL has expired', async () => {
      const signed = await signUpload();
      harness.clock.advance({ seconds: 901 });
      expect((await harness.upload(signed, png)).status).toBe(403);
      expect(await storage.stat(key)).toBeNull();
    });

    it('refuses an upload URL that was changed', async () => {
      const signed = await signUpload();
      const other = `projects/${randomUUID()}/assets/${randomUUID()}`;
      const changed = {
        ...signed,
        url: signed.url.replace(key, other).replace(/.$/, (c) => (c === '0' ? '1' : '0')),
      };
      expect((await harness.upload(changed, png)).status).toBe(403);
      expect(await storage.stat(other)).toBeNull();
    });

    it('serves a signed download as an attachment until it expires', async () => {
      await harness.upload(await signUpload(), png);
      const url = await signDownload(60);

      const response = await harness.download(url);
      expect(response.status).toBe(200);
      expect(response.body).toEqual(png);
      expect(response.headers.get('content-type')).toBe('image/png');
      expect(response.headers.get('content-disposition')).toBe(
        `attachment; filename="cover.png"; filename*=UTF-8''cover.png`,
      );

      harness.clock.advance({ seconds: 61 });
      expect((await harness.download(url)).status).toBe(403);
    });

    it('signs a download only for the object it names', async () => {
      await harness.upload(await signUpload(), png);
      const url = await signDownload();
      expect(
        (await harness.download(url.replace(/.$/, (c) => (c === '0' ? '1' : '0')))).status,
      ).toBe(403);
    });

    it('deletes an object, and does not mind one that is gone', async () => {
      await harness.upload(await signUpload(), png);
      await storage.delete(key);
      expect(await storage.stat(key)).toBeNull();
      await storage.delete(key);
      expect((await harness.download(await signDownload())).status).toBe(404);
    });

    it('replaces an object uploaded again', async () => {
      await harness.upload(await signUpload(), png);
      const text = new TextEncoder().encode('Shot list');
      await harness.upload(await signUpload(text.length, 'text/plain'), text);
      expect(await storage.stat(key)).toEqual({ size: text.length, contentType: 'text/plain' });
      expect(await storage.readStart(key, 64)).toEqual(text);
    });
  });
}
