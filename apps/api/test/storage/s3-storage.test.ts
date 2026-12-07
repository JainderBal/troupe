import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { ExternalService } from '../../src/domain/errors.js';
import { S3ObjectStorage } from '../../src/infra/s3-storage.js';
import { FakeS3 } from '../../src/testing/fake-s3.js';
import { FixedClock } from '../../src/testing/fixed-clock.js';
import { objectStorageContract, type StorageResponse } from './object-storage.contract.js';

const BUCKET = 'troupe-test';
const REGION = 'auto';
// Made up for each run: the fake knows them, nothing else does.
const ACCESS_KEY_ID = randomBytes(10).toString('hex');
const SECRET_ACCESS_KEY = randomBytes(20).toString('hex');

const started: FakeS3[] = [];
const clients: S3ObjectStorage[] = [];

afterAll(async () => {
  for (const client of clients) client.close();
  await Promise.all(started.map((fake) => fake.stop()));
});

async function s3(options: { readonly secret?: string } = {}) {
  const clock = new FixedClock(new Date());
  const fake = await FakeS3.start({
    bucket: BUCKET,
    region: REGION,
    accessKeyId: ACCESS_KEY_ID,
    secretAccessKey: SECRET_ACCESS_KEY,
    clock,
  });
  started.push(fake);
  const storage = new S3ObjectStorage({
    endpoint: fake.url,
    region: REGION,
    bucket: BUCKET,
    accessKeyId: ACCESS_KEY_ID,
    secretAccessKey: options.secret ?? SECRET_ACCESS_KEY,
    forcePathStyle: true,
    clock,
  });
  clients.push(storage);
  return { storage, clock, fake };
}

async function answer(response: Response): Promise<StorageResponse> {
  return {
    status: response.status,
    headers: response.headers,
    body: new Uint8Array(await response.arrayBuffer()),
  };
}

objectStorageContract('S3, against a fake S3', async () => {
  const { storage, clock } = await s3();
  return {
    storage,
    clock,
    async upload(signed, body, headers = {}) {
      return answer(
        await fetch(signed.url, {
          method: signed.method,
          headers: { ...signed.headers, ...headers },
          body,
        }),
      );
    },
    async download(url) {
      return answer(await fetch(url));
    },
  };
});

describe('S3ObjectStorage', () => {
  it('signs uploads for their type and size, and downloads for their headers', async () => {
    const { storage, clock } = await s3();
    const expiresAt = new Date(clock.now().getTime() + 900_000);
    const key = 'projects/p/assets/a';
    const upload = new URL(
      (await storage.signUpload({ key, contentType: 'image/png', size: 12, expiresAt })).url,
    );
    expect(upload.pathname).toBe(`/${BUCKET}/${key}`);
    expect(upload.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect(upload.searchParams.get('X-Amz-Expires')).toBe('900');
    // No checksum of an empty body that the real file would not match.
    expect([...upload.searchParams.keys()].some((name) => /checksum/i.test(name))).toBe(false);

    const download = new URL(
      await storage.signDownload({
        key,
        contentType: 'text/plain; charset=utf-8',
        contentDisposition: 'attachment; filename="a.txt"',
        expiresAt: new Date(clock.now().getTime() + 300_000),
      }),
    );
    expect(download.searchParams.get('response-content-type')).toBe('text/plain; charset=utf-8');
    expect(download.searchParams.get('response-content-disposition')).toBe(
      'attachment; filename="a.txt"',
    );
    expect(download.searchParams.get('X-Amz-Expires')).toBe('300');
  });

  it('reports storage it cannot use as unavailable', async () => {
    const { storage } = await s3({ secret: randomBytes(20).toString('hex') });
    for (const call of [
      () => storage.stat('projects/p/assets/a'),
      () => storage.readStart('projects/p/assets/a', 8),
      () => storage.delete('projects/p/assets/a'),
    ]) {
      const error: unknown = await call().catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(ExternalService);
      expect(error).toMatchObject({ code: 'storage_unavailable', service: 'storage' });
    }
  });

  it('reads nothing from an empty object', async () => {
    const { storage, fake } = await s3();
    fake.objects.set('projects/p/assets/empty', {
      body: Buffer.alloc(0),
      contentType: 'text/plain',
    });
    expect(await storage.stat('projects/p/assets/empty')).toEqual({
      size: 0,
      contentType: 'text/plain',
    });
    expect(await storage.readStart('projects/p/assets/empty', 8)).toEqual(new Uint8Array());
  });
});
