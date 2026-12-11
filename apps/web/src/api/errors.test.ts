import { describe, expect, it } from 'vitest';
import { ApiError, asProblem, unwrap } from './errors';

const problem = {
  type: 'urn:troupe:problem:not_found',
  title: 'Not found',
  status: 404,
  detail: 'There is no project with that id.',
  code: 'project_not_found',
  requestId: 'req-1',
};

describe('unwrap', () => {
  it('gives the data of a call that worked', async () => {
    const data = { ok: true };
    await expect(unwrap(Promise.resolve({ data, response: new Response(null) }))).resolves.toBe(
      data,
    );
  });

  it('throws the API’s problem as an ApiError', async () => {
    const call = Promise.resolve({ error: problem, response: new Response(null, { status: 404 }) });
    const error = await unwrap(call).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 404,
      code: 'project_not_found',
      message: 'There is no project with that id.',
    });
  });

  it('says what it can when the answer wasn’t a problem', async () => {
    const call = Promise.resolve({
      error: 'Bad gateway',
      response: new Response(null, { status: 502 }),
    });
    const error = await unwrap(call).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 502, code: null, problem: null });
    expect((error as Error).message).toBe('The API answered 502.');
  });
});

describe('asProblem', () => {
  it('knows a problem by its code, title and status', () => {
    expect(asProblem(problem)).toBe(problem);
    expect(asProblem({ code: 'x' })).toBeNull();
    expect(asProblem(null)).toBeNull();
    expect(asProblem('nope')).toBeNull();
  });
});
