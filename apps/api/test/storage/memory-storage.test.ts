import { describe, expect, it } from 'vitest';
import { FixedClock } from '../../src/testing/fixed-clock.js';
import { MemoryObjectStorage } from '../../src/testing/memory-storage.js';
import { objectStorageContract } from './object-storage.contract.js';
import { throughApi } from './through-api.js';

const PUBLIC_URL = 'http://localhost:4000';

function memory(clock = new FixedClock()) {
  return { storage: new MemoryObjectStorage({ publicUrl: PUBLIC_URL, clock }), clock };
}

objectStorageContract('memory', () => {
  const { storage, clock } = memory();
  return Promise.resolve(throughApi(storage, clock));
});

describe('MemoryObjectStorage', () => {
  const key = 'projects/a1/assets/b2';
  const target = (clock: FixedClock) => ({
    key,
    contentType: 'text/plain',
    expiresAt: new Date(clock.now().getTime() + 60_000),
  });

  it('uploads and downloads through its URLs, as a browser would', async () => {
    const { storage, clock } = memory();
    const text = new TextEncoder().encode('Shot list');
    const signed = await storage.signUpload({ ...target(clock), size: text.length });
    expect(signed.url).toMatch(/^http:\/\/localhost:4000\/api\/v1\/uploads\/[\w-]+$/);

    await expect(
      storage.upload(signed, text, { 'Content-Type': 'text/html' }),
    ).rejects.toMatchObject({ code: 'upload_headers_mismatch' });
    await storage.upload(signed, text);
    const url = await storage.signDownload({ ...target(clock), contentDisposition: 'attachment' });
    expect(await storage.download(url)).toEqual({
      body: text,
      contentType: 'text/plain',
      contentDisposition: 'attachment',
    });
    await expect(storage.download(`${url}x`)).rejects.toMatchObject({ code: 'url_invalid' });
    await expect(storage.download('https://elsewhere.test/x')).rejects.toMatchObject({
      code: 'url_invalid',
    });
  });

  it('fails every call during an outage', async () => {
    const { storage, clock } = memory();
    storage.outage = true;
    const unavailable = { kind: 'external_service', code: 'storage_unavailable' };
    await expect(storage.stat(key)).rejects.toMatchObject(unavailable);
    await expect(storage.delete(key)).rejects.toMatchObject(unavailable);
    await expect(storage.signUpload({ ...target(clock), size: 1 })).rejects.toMatchObject(
      unavailable,
    );
    storage.outage = false;
    expect(await storage.stat(key)).toBeNull();
  });
});
