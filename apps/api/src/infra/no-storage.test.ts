import { describe, expect, it } from 'vitest';
import { Unavailable } from '../domain/errors.js';
import type { ObjectStorage } from '../ports/storage.js';
import { NoObjectStorage } from './no-storage.js';

describe('NoObjectStorage', () => {
  it('refuses to keep, serve or delete any file, as not set up rather than failing', async () => {
    // Used through the port, as the asset service uses it.
    const storage: ObjectStorage = new NoObjectStorage();
    const key = 'projects/p/assets/a';
    const refusals = [
      storage.signUpload({
        key,
        contentType: 'image/png',
        size: 64,
        expiresAt: new Date('2026-03-01T10:15:00Z'),
      }),
      storage.signDownload({
        key,
        contentType: 'image/png',
        contentDisposition: 'attachment; filename="Cover art.png"',
        expiresAt: new Date('2026-03-01T10:15:00Z'),
      }),
      storage.stat(key),
      storage.readStart(key, 16),
      storage.delete(key),
    ];
    for (const refusal of refusals) {
      const error: unknown = await refusal.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Unavailable);
      expect(error).toMatchObject({ kind: 'unavailable', code: 'storage_not_configured' });
    }
  });
});
