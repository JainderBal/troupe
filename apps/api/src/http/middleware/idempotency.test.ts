import { randomUUID } from 'node:crypto';
import { createRoute, z } from '@hono/zod-openapi';
import { beforeEach, describe, expect, it } from 'vitest';
import { Validation } from '../../domain/errors.js';
import { MemoryIdempotencyStore } from '../../infra/memory-idempotency-store.js';
import type { IdempotencyClaimRef, StoredResponse } from '../../ports/idempotency.js';
import { createTestApp } from '../../testing/http.js';
import { problemResponses } from '../schemas.js';
import { setETag } from '../versioning.js';

/** Clients send a fresh UUID with every new action. */
const KEY = randomUUID();

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** A store whose settling fails, to prove the response survives it. */
class FlakyStore extends MemoryIdempotencyStore {
  failure: 'throws' | 'taken_over' | null = null;
  /** Every response stored, as it was. */
  readonly stored: StoredResponse[] = [];

  override complete(claim: IdempotencyClaimRef, response: StoredResponse): Promise<boolean> {
    if (this.failure === 'throws') return Promise.reject(new Error('database went away'));
    if (this.failure === 'taken_over') return Promise.resolve(false);
    this.stored.push(response);
    return super.complete(claim, response);
  }
}

function setup() {
  const store = new FlakyStore();
  const { app, clock, logger } = createTestApp({ idempotencyStore: store });
  const notes = new Map<string, { id: string; title: string }>();
  let hold: Promise<void> | null = null;
  const entered = { count: 0 };

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/test/notes',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: z.object({ title: z.string().min(1) }) } },
        },
      },
      responses: {
        201: {
          description: 'Created.',
          content: {
            'application/json': { schema: z.object({ id: z.string(), title: z.string() }) },
          },
        },
        ...problemResponses(400, 409, 422),
      },
    }),
    async (c) => {
      entered.count += 1;
      if (hold) await hold;
      const { title } = c.req.valid('json');
      if (title === 'bad') throw new Validation('bad_title', 'That title is not allowed.');
      const note = { id: `note-${notes.size + 1}`, title };
      notes.set(note.id, note);
      c.header('Location', `/api/test/notes/${note.id}`);
      setETag(c, 1);
      return c.json(note, 201);
    },
  );
  app.post('/api/test/ping', (c) => c.body(null, 204));
  // Like a token made: its secret is shown once.
  app.post('/api/test/secret', (c) => {
    entered.count += 1;
    c.header('Cache-Control', 'private, No-Store');
    return c.json({ secret: `secret-${entered.count}` }, 201);
  });
  app.post('/api/test/crash', () => {
    // A thrown non-Error skips Hono's error handler, like a crash in a dependency.
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    throw 'not an Error';
  });

  const post = (body: unknown, headers: Record<string, string> = {}, path = '/api/test/notes') =>
    Promise.resolve(
      app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
    );
  const holdRequests = () => {
    const release = gate();
    hold = release.opened;
    return () => {
      hold = null;
      release.open();
    };
  };

  return { app, clock, logger, store, notes, entered, post, holdRequests };
}

describe('idempotency', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it('leaves requests without a key alone', async () => {
    expect((await ctx.post({ title: 'One' })).status).toBe(201);
    expect((await ctx.post({ title: 'One' })).status).toBe(201);
    expect(ctx.notes.size).toBe(2);
  });

  it('replays the first response to a retry, without running the route again', async () => {
    const first = await ctx.post({ title: 'Launch plan' }, { 'Idempotency-Key': KEY });
    expect(first.status).toBe(201);
    expect(first.headers.get('idempotent-replayed')).toBeNull();

    const retry = await ctx.post({ title: 'Launch plan' }, { 'Idempotency-Key': KEY });
    expect(retry.status).toBe(201);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    expect(retry.headers.get('content-type')).toBe('application/json');
    expect(retry.headers.get('location')).toBe('/api/test/notes/note-1');
    expect(retry.headers.get('etag')).toBe('"1"');
    expect(retry.headers.get('x-request-id')).not.toBe(first.headers.get('x-request-id'));
    expect(await retry.json()).toEqual({ id: 'note-1', title: 'Launch plan' });

    expect(ctx.notes.size).toBe(1);
    expect(ctx.entered.count).toBe(1);
    expect(ctx.logger.find('idempotent replay')?.fields).toMatchObject({ status: 201 });
  });

  it('refuses the key for a different body or route with 422', async () => {
    await ctx.post({ title: 'Launch plan' }, { 'Idempotency-Key': KEY });

    const otherBody = await ctx.post({ title: 'Something else' }, { 'Idempotency-Key': KEY });
    expect(otherBody.status).toBe(422);
    expect(await otherBody.json()).toMatchObject({ code: 'idempotency_key_reused' });

    const otherRoute = await ctx.post(
      { title: 'Launch plan' },
      { 'Idempotency-Key': KEY },
      '/api/test/ping',
    );
    expect(otherRoute.status).toBe(422);
    expect(ctx.notes.size).toBe(1);
  });

  it('gives every caller their own keys', async () => {
    const forA = await ctx.post(
      { title: 'A' },
      { 'Idempotency-Key': KEY, 'X-Forwarded-For': '203.0.113.1' },
    );
    const forB = await ctx.post(
      { title: 'B' },
      { 'Idempotency-Key': KEY, 'X-Forwarded-For': '203.0.113.2' },
    );
    expect([forA.status, forB.status]).toEqual([201, 201]);
    expect(ctx.notes.size).toBe(2);
  });

  it('answers 409 with Retry-After while the first request is still running', async () => {
    const release = ctx.holdRequests();
    const first = ctx.post({ title: 'Launch plan' }, { 'Idempotency-Key': KEY });
    await expect.poll(() => ctx.entered.count).toBe(1);

    const duplicate = await ctx.post({ title: 'Launch plan' }, { 'Idempotency-Key': KEY });
    expect(duplicate.status).toBe(409);
    expect(duplicate.headers.get('retry-after')).toBe('1');
    expect(await duplicate.json()).toMatchObject({ code: 'idempotency_key_in_use' });

    release();
    expect((await first).status).toBe(201);
    const later = await ctx.post({ title: 'Launch plan' }, { 'Idempotency-Key': KEY });
    expect(later.headers.get('idempotent-replayed')).toBe('true');
    expect(ctx.notes.size).toBe(1);
    expect(ctx.entered.count).toBe(1);
  });

  it('lets one of many concurrent duplicates run', async () => {
    const release = ctx.holdRequests();
    const attempts = Array.from({ length: 8 }, () =>
      ctx.post({ title: 'Launch plan' }, { 'Idempotency-Key': KEY }),
    );
    await expect.poll(() => ctx.entered.count).toBe(1);
    release();
    const statuses = (await Promise.all(attempts)).map((response) => response.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409, 409, 409, 409]);
    expect(ctx.notes.size).toBe(1);
  });

  it('releases the key when the request fails, so a retry runs again', async () => {
    const refused = await ctx.post({ title: 'bad' }, { 'Idempotency-Key': KEY });
    expect(refused.status).toBe(422);
    const again = await ctx.post({ title: 'bad' }, { 'Idempotency-Key': KEY });
    expect(again.status).toBe(422);
    expect(again.headers.get('idempotent-replayed')).toBeNull();
    expect(ctx.entered.count).toBe(2);

    const malformed = await ctx.post({ title: '' }, { 'Idempotency-Key': KEY });
    expect(malformed.status).toBe(400);

    const fixed = await ctx.post({ title: 'Good title' }, { 'Idempotency-Key': KEY });
    expect(fixed.status).toBe(201);
  });

  it('replays an empty 204', async () => {
    await ctx.post({}, { 'Idempotency-Key': KEY }, '/api/test/ping');
    const retry = await ctx.post({}, { 'Idempotency-Key': KEY }, '/api/test/ping');
    expect(retry.status).toBe(204);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    expect(await retry.text()).toBe('');
  });

  it('keeps only that a no-store response ran: a retry is refused, and never shown it', async () => {
    const first = await ctx.post({}, { 'Idempotency-Key': KEY }, '/api/test/secret');
    expect(first.status).toBe(201);
    expect(ctx.store.stored).toEqual([
      { status: 201, headers: { 'cache-control': 'no-store' }, body: '' },
    ]);

    const retry = await ctx.post({}, { 'Idempotency-Key': KEY }, '/api/test/secret');
    expect(retry.status).toBe(409);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    expect(await retry.json()).toMatchObject({ code: 'idempotency_response_not_kept' });
    expect(ctx.entered.count).toBe(1);
  });

  it('forgets a key after a day', async () => {
    await ctx.post({ title: 'Launch plan' }, { 'Idempotency-Key': KEY });
    ctx.clock.advance({ hours: 24 });
    const reused = await ctx.post({ title: 'Next plan' }, { 'Idempotency-Key': KEY });
    expect(reused.status).toBe(201);
    expect(ctx.notes.size).toBe(2);
  });

  it.each([
    ['too long', 'k'.repeat(256)],
    ['with spaces', 'my key'],
    ['empty', ''],
  ])('refuses a key that is %s with 400', async (_, key) => {
    const response = await ctx.post({ title: 'Launch plan' }, { 'Idempotency-Key': key });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'invalid_request',
      errors: [{ path: 'header.idempotency-key' }],
    });
    expect(ctx.notes.size).toBe(0);
  });

  it('ignores the key on other methods', async () => {
    const response = await ctx.app.request('/api/v1/meta', { headers: { 'Idempotency-Key': KEY } });
    expect(response.status).toBe(200);
    expect(response.headers.get('idempotent-replayed')).toBeNull();
  });

  it('keeps the response when the key cannot be stored, and logs it', async () => {
    ctx.store.failure = 'throws';
    const response = await ctx.post({ title: 'Launch plan' }, { 'Idempotency-Key': KEY });
    expect(response.status).toBe(201);
    expect(ctx.logger.find('idempotency key could not be settled')).toMatchObject({
      level: 'error',
      fields: { err: 'database went away' },
    });

    ctx.store.failure = 'taken_over';
    await ctx.post({ title: 'Other' }, { 'Idempotency-Key': 'another-key' });
    expect(
      ctx.logger.find('idempotency key was taken over before the response was stored')?.level,
    ).toBe('warn');
  });

  it('releases the key when the route crashes outside the error handler', async () => {
    await expect(ctx.post({}, { 'Idempotency-Key': KEY }, '/api/test/crash')).rejects.toBe(
      'not an Error',
    );
    await expect(ctx.post({}, { 'Idempotency-Key': KEY }, '/api/test/crash')).rejects.toBe(
      'not an Error',
    );
  });
});
