import { createRoute, z } from '@hono/zod-openapi';
import { beforeEach, describe, expect, it } from 'vitest';
import { NotFound } from '../domain/errors.js';
import { assertVersion, FIRST_VERSION, nextVersion } from '../domain/versioning.js';
import { createTestApp } from '../testing/http.js';
import { problemResponses } from './schemas.js';
import {
  etag,
  ETagHeaderSchema,
  IfMatchHeaderSchema,
  setETag,
  versionFromIfMatch,
} from './versioning.js';

interface Note {
  readonly id: string;
  readonly title: string;
  readonly version: number;
}

const NoteSchema = z
  .object({ id: z.string(), title: z.string(), version: z.number().int() })
  .openapi('TestNote');
const NoteParams = z.object({ id: z.string() });

/** A versioned test resource, wired the way feature routes will be. */
function setup() {
  const { app } = createTestApp();
  const notes = new Map<string, Note>([
    ['n1', { id: 'n1', title: 'Draft', version: FIRST_VERSION }],
  ]);
  const find = (id: string): Note => {
    const note = notes.get(id);
    if (!note) throw new NotFound('note_not_found', 'Note not found.');
    return note;
  };

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/test/notes/{id}',
      request: { params: NoteParams },
      responses: {
        200: {
          description: 'The note.',
          headers: ETagHeaderSchema,
          content: { 'application/json': { schema: NoteSchema } },
        },
        ...problemResponses(404),
      },
    }),
    (c) => {
      const note = find(c.req.valid('param').id);
      setETag(c, note.version);
      return c.json(note, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'patch',
      path: '/api/test/notes/{id}',
      request: {
        params: NoteParams,
        headers: IfMatchHeaderSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: z.object({ title: z.string().min(1) }) } },
        },
      },
      responses: {
        200: {
          description: 'The changed note.',
          headers: ETagHeaderSchema,
          content: { 'application/json': { schema: NoteSchema } },
        },
        ...problemResponses(400, 404, 412),
      },
    }),
    (c) => {
      const note = find(c.req.valid('param').id);
      assertVersion(note.version, versionFromIfMatch(c.req.valid('header')['if-match']), 'note');
      const changed = {
        ...note,
        title: c.req.valid('json').title,
        version: nextVersion(note.version),
      };
      notes.set(changed.id, changed);
      setETag(c, changed.version);
      return c.json(changed, 200);
    },
  );

  const rename = (title: string, ifMatch?: string) =>
    app.request('/api/test/notes/n1', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...(ifMatch === undefined ? {} : { 'If-Match': ifMatch }),
      },
      body: JSON.stringify({ title }),
    });

  return { app, notes, rename };
}

describe('versioned resources over HTTP', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it('sends the version as a strong ETag', async () => {
    const response = await ctx.app.request('/api/test/notes/n1');
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('"1"');
    expect(await response.json()).toEqual({ id: 'n1', title: 'Draft', version: 1 });
  });

  it('applies a change made against the current version and sends the next ETag', async () => {
    const response = await ctx.rename('Final', '"1"');
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('"2"');
    expect(await response.json()).toEqual({ id: 'n1', title: 'Final', version: 2 });
  });

  it('refuses a stale If-Match with 412 problem+json and the current version', async () => {
    expect((await ctx.rename('First edit', '"1"')).status).toBe(200);

    const stale = await ctx.rename('Second edit, from an old copy', '"1"');
    expect(stale.status).toBe(412);
    expect(stale.headers.get('content-type')).toBe('application/problem+json');
    expect(await stale.json()).toMatchObject({
      type: 'urn:troupe:problem:precondition_failed',
      status: 412,
      code: 'stale_version',
      details: { currentVersion: 2 },
    });
    expect(ctx.notes.get('n1')).toEqual({ id: 'n1', title: 'First edit', version: 2 });
  });

  it('accepts an ETag a proxy weakened', async () => {
    expect((await ctx.rename('Final', 'W/"1"')).status).toBe(200);
  });

  it.each([
    ['missing', undefined],
    ['unquoted', '1'],
    ['not a number', '"one"'],
    ['zero', '"0"'],
    ['a wildcard', '*'],
    ['several ETags', '"1", "2"'],
  ])('refuses %s If-Match with 400 before the handler runs', async (_, ifMatch) => {
    const response = await ctx.rename('Never applied', ifMatch);
    expect(response.status).toBe(400);
    const problem = (await response.json()) as { code: string; errors: { path: string }[] };
    expect(problem.code).toBe('invalid_request');
    expect(problem.errors.map((error) => error.path)).toEqual(['header.if-match']);
    expect(ctx.notes.get('n1')?.title).toBe('Draft');
  });

  it('documents If-Match and ETag in the OpenAPI document', async () => {
    const document = (await (await ctx.app.request('/api/openapi.json')).json()) as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    const operations = document.paths['/api/test/notes/{id}'];
    expect(operations?.patch?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'if-match', in: 'header', required: true }),
      ]),
    );
    expect(operations?.get?.responses).toMatchObject({
      200: { headers: { ETag: { schema: { type: 'string' } } } },
    });
  });
});

describe('etag helpers', () => {
  it('formats and parses versions', () => {
    expect(etag(12)).toBe('"12"');
    expect(versionFromIfMatch('"12"')).toBe(12);
    expect(versionFromIfMatch('W/"7"')).toBe(7);
  });

  it('refuses to read an If-Match value that skipped validation', () => {
    expect(() => versionFromIfMatch('*')).toThrow(/IfMatchHeaderSchema/);
  });
});
