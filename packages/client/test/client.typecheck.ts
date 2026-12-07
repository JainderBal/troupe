/**
 * Compile-time checks: this file is type-checked (never run) to prove the generated types match
 * the API. If a route or schema changes without regenerating the client, typecheck fails here.
 */
import { createTroupeClient, type Problem } from '../src/index.js';

const api = createTroupeClient({ baseUrl: 'http://localhost:4000', getToken: () => null });

export async function readApiVersion(): Promise<string> {
  const { data, error } = await api.GET('/api/v1/meta');
  if (error) {
    const problem: Problem = error;
    return problem.code;
  }
  const version: string = data.apiVersion;
  return version;
}

export async function unknownPathsAreRejected(): Promise<void> {
  // @ts-expect-error: paths that the API does not define are type errors.
  await api.GET('/api/v1/not-a-route');
}
