import {
  keepPreviousData,
  QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { createTroupeClient, type TroupeClient } from '@troupe/client';
import { API_URL } from '../env';
import { ApiError, unwrap } from './errors';
import { useSession } from './session';

/** Refusals (4xx) won't change by asking again; a failed or overloaded request might. */
export function shouldRetry(failures: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status < 500 && error.status !== 429) return false;
  return failures < 2;
}

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: shouldRetry, staleTime: 15_000 } },
  });
}

/** Signed-out calls, such as `meta`: no credentials go with them. */
export const publicClient = createTroupeClient({ baseUrl: API_URL });

/** The API's name, version and how people sign in. Asked once per page load. */
export function useMeta() {
  return useQuery({
    queryKey: ['meta'],
    queryFn: () => unwrap(publicClient.GET('/api/v1/meta')),
    staleTime: Infinity,
    retry: false,
  });
}

/**
 * A signed-in read. Its key starts with who is signed in, so one person's answers never show for
 * another, and switching back to someone shows theirs at once.
 */
export function useApiQuery<T>(
  key: readonly unknown[],
  read: (client: TroupeClient) => Promise<T>,
) {
  const { client, who } = useSession();
  return useQuery({
    queryKey: ['as', who, ...key],
    queryFn: () => read(client),
    enabled: typeof who === 'string',
    placeholderData: keepPreviousData,
  });
}

export function useMe() {
  return useApiQuery(['me'], (client) => unwrap(client.GET('/api/v1/me')));
}

export function useProjects() {
  return useApiQuery(['projects'], (client) =>
    unwrap(client.GET('/api/v1/projects', { params: { query: { limit: 50 } } })),
  );
}

/**
 * A signed-in change. Once it succeeds, the reads under each of `refresh` (keys without the person)
 * are asked again.
 */
export function useApiMutation<I, O>(
  run: (client: TroupeClient, input: I) => Promise<O>,
  refresh: readonly (readonly unknown[])[] = [],
) {
  const { client, who } = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: I) => run(client, input),
    onSuccess: async () => {
      await Promise.all(
        refresh.map((key) => queryClient.invalidateQueries({ queryKey: ['as', who, ...key] })),
      );
    },
  });
}
