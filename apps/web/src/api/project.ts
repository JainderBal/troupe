import { useQuery } from '@tanstack/react-query';
import { unwrap } from './errors';
import { publicClient, useApiQuery } from './queries';

/** Reads about one project. Each key starts with `project` and its id, so a change can refresh them all. */
const path = (projectId: string) => ({ params: { path: { projectId } } });

export function useProject(projectId: string) {
  return useApiQuery(['project', projectId], (client) =>
    unwrap(client.GET('/api/v1/projects/{projectId}', path(projectId))),
  );
}

export function usePermissions(projectId: string) {
  return useApiQuery(['project', projectId, 'permissions'], (client) =>
    unwrap(client.GET('/api/v1/projects/{projectId}/permissions', path(projectId))),
  );
}

export function useMembers(projectId: string) {
  return useApiQuery(['project', projectId, 'members'], (client) =>
    unwrap(client.GET('/api/v1/projects/{projectId}/members', path(projectId))),
  );
}

export function useRoles(projectId: string) {
  return useApiQuery(['project', projectId, 'roles'], (client) =>
    unwrap(client.GET('/api/v1/projects/{projectId}/roles', path(projectId))),
  );
}

export function usePitchPage(projectId: string) {
  return useApiQuery(['project', projectId, 'page'], (client) =>
    unwrap(client.GET('/api/v1/projects/{projectId}/page', path(projectId))),
  );
}

export function useApplications(projectId: string, enabled: boolean) {
  return useApiQuery(['project', projectId, 'applications', enabled], (client) =>
    enabled
      ? unwrap(
          client.GET('/api/v1/projects/{projectId}/applications', {
            params: { path: { projectId }, query: { limit: 50 } },
          }),
        )
      : Promise.resolve({ items: [], nextCursor: null }),
  );
}

export function useMyApplications() {
  return useApiQuery(['my-applications'], (client) =>
    unwrap(client.GET('/api/v1/me/applications', { params: { query: { limit: 50 } } })),
  );
}

/** A project's page as anyone with its link sees it. No credentials go with it. */
export function usePublicPage(token: string, ref: string | null) {
  return useQuery({
    queryKey: ['public-page', token],
    queryFn: () =>
      unwrap(
        publicClient.GET('/api/v1/public/pages/{token}', {
          params: { path: { token }, query: ref ? { ref } : {} },
        }),
      ),
  });
}

/** The in-app path of a page link the API gives (`https://…/p/abc`), so the app can open it itself. */
export function pagePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** `If-Match` for a resource at `version`. */
export const ifMatch = (version: number) => ({ 'if-match': `"${version}"` });
