import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LocalObjectStorage } from '../../src/infra/local-storage.js';
import { FixedClock } from '../../src/testing/fixed-clock.js';
import { objectStorageContract } from './object-storage.contract.js';
import { throughApi, tokenOf } from './through-api.js';

const PUBLIC_URL = 'http://localhost:3000';
const folders: string[] = [];

afterAll(async () => {
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});

async function folder(): Promise<string> {
  const made = await mkdtemp(path.join(tmpdir(), 'troupe-storage-'));
  folders.push(made);
  return made;
}

async function local(clock = new FixedClock()) {
  const storage = new LocalObjectStorage({ dir: await folder(), publicUrl: PUBLIC_URL, clock });
  return { storage, clock };
}

objectStorageContract('local disk', async () => {
  const { storage, clock } = await local();
  return throughApi(storage, clock);
});

describe('LocalObjectStorage', () => {
  const key = 'projects/a1/assets/b2';

  it('signs URLs on the API, for uploads and downloads', async () => {
    const { storage, clock } = await local();
    const expiresAt = new Date(clock.now().getTime() + 60_000);
    const upload = await storage.signUpload({ key, contentType: 'image/png', size: 4, expiresAt });
    expect(upload.url).toMatch(/^http:\/\/localhost:3000\/api\/v1\/uploads\/[\w-]+\.[\w-]+$/);
    const download = await storage.signDownload({
      key,
      contentType: 'image/png',
      contentDisposition: 'attachment',
      expiresAt,
    });
    expect(download).toMatch(/^http:\/\/localhost:3000\/api\/v1\/downloads\/[\w-]+\.[\w-]+$/);
    // An upload URL does not download, nor a download URL upload.
    await expect(storage.open(tokenOf(upload.url))).rejects.toMatchObject({
      code: 'url_invalid',
    });
    await expect(
      storage.receive(tokenOf(download), {
        contentType: 'image/png',
        contentLength: 4,
        body: null,
      }),
    ).rejects.toMatchObject({ code: 'url_invalid' });
  });

  it('says which header or limit an upload broke', async () => {
    const { storage, clock } = await local();
    const signed = await storage.signUpload({
      key,
      contentType: 'image/png',
      size: 4,
      expiresAt: new Date(clock.now().getTime() + 60_000),
    });
    const send = (contentType: string | null, contentLength: number | null, bytes: number) =>
      storage.receive(tokenOf(signed.url), {
        contentType,
        contentLength,
        body: new Response(new Uint8Array(bytes)).body,
      });
    await expect(send(null, 4, 4)).rejects.toMatchObject({ code: 'upload_headers_mismatch' });
    await expect(send('image/png', null, 4)).rejects.toMatchObject({
      code: 'upload_headers_mismatch',
    });
    // A body longer than its Content-Length says.
    await expect(send('image/png', 4, 5)).rejects.toMatchObject({
      code: 'upload_headers_mismatch',
    });
    // And one shorter.
    await expect(send('image/png', 4, 3)).rejects.toMatchObject({
      code: 'upload_headers_mismatch',
    });
    await expect(send('image/png', 4, 4)).resolves.toBeUndefined();
    clock.advance({ minutes: 1 });
    await expect(send('image/png', 4, 4)).rejects.toMatchObject({ code: 'url_expired' });
  });

  it('refuses tokens it did not sign, or that are not tokens', async () => {
    const { storage } = await local();
    const other = (await local()).storage;
    const signed = await other.signDownload({
      key,
      contentType: 'image/png',
      contentDisposition: 'attachment',
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });
    for (const token of [tokenOf(signed), 'nope', 'a.b.c', '.', `${'x'.repeat(10)}.`]) {
      await expect(storage.open(token)).rejects.toMatchObject({ code: 'url_invalid' });
    }
  });

  it('accepts a token only as it was written, not in another spelling of its signature', async () => {
    const { storage } = await local();
    const token = tokenOf(
      await storage.signDownload({
        key,
        contentType: 'image/png',
        contentDisposition: 'attachment',
        expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      }),
    );
    // A 32-byte signature ends in a character with 2 spare bits: 3 other characters decode the same.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(token.at(-1)!);
    const respellings = [0, 1, 2, 3]
      .map((spare) => alphabet[(last & ~3) | spare]!)
      .filter((character) => character !== token.at(-1));
    expect(respellings).toHaveLength(3);
    for (const character of respellings) {
      const respelled = `${token.slice(0, -1)}${character}`;
      expect(Buffer.from(respelled.split('.')[1]!, 'base64url')).toEqual(
        Buffer.from(token.split('.')[1]!, 'base64url'),
      );
      await expect(storage.open(respelled)).rejects.toMatchObject({ code: 'url_invalid' });
    }
  });

  it('leaves nothing half written when an upload fails', async () => {
    const dir = await folder();
    const clock = new FixedClock();
    const storage = new LocalObjectStorage({ dir, publicUrl: PUBLIC_URL, clock });
    const signed = await storage.signUpload({
      key,
      contentType: 'image/png',
      size: 4,
      expiresAt: new Date(clock.now().getTime() + 60_000),
    });
    const failing = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        controller.error(new Error('connection reset'));
      },
    });
    await expect(
      storage.receive(tokenOf(signed.url), {
        contentType: 'image/png',
        contentLength: 4,
        body: failing,
      }),
    ).rejects.toMatchObject({ code: 'storage_unavailable' });
    expect(await readdir(path.join(dir, 'projects', 'a1', 'assets'))).toEqual([]);
  });

  it('keeps objects inside its folder', async () => {
    const { storage } = await local();
    for (const bad of ['../etc/passwd', '/etc/passwd', 'projects//a', 'Projects/A', 'a/../b']) {
      await expect(storage.stat(bad)).rejects.toThrow('Not a storage key');
      expect(() =>
        storage.signUpload({ key: bad, contentType: 'image/png', size: 1, expiresAt: new Date() }),
      ).toThrow('Not a storage key');
    }
  });
});
