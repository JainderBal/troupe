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

export function useTasks(projectId: string) {
  return useApiQuery(['project', projectId, 'tasks'], (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/tasks', {
        params: { path: { projectId }, query: { limit: 100 } },
      }),
    ),
  );
}

export function useTask(projectId: string, taskId: string) {
  return useApiQuery(['project', projectId, 'task', taskId], (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/tasks/{taskId}', {
        params: { path: { projectId, taskId } },
      }),
    ),
  );
}

export function useTaskCommand(projectId: string, taskId: string) {
  return useApiQuery(['project', projectId, 'task', taskId, 'command'], (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/tasks/{taskId}/claude-code-command', {
        params: { path: { projectId, taskId } },
      }),
    ),
  );
}

/** The group chat (no task) or a task's thread. Listing a task's channel opens it. */
export function useChannel(projectId: string, taskId?: string) {
  return useApiQuery(['project', projectId, 'channels', taskId ?? 'project'], async (client) => {
    const list = await unwrap(
      client.GET('/api/v1/projects/{projectId}/channels', {
        params: { path: { projectId }, query: taskId ? { taskId } : {} },
      }),
    );
    return list.items.find((c) => (taskId ? c.taskId === taskId : c.kind === 'project')) ?? null;
  });
}

export function useMessages(projectId: string, channelId: string | undefined) {
  return useApiQuery(['project', projectId, 'messages', channelId], async (client) =>
    channelId
      ? unwrap(
          client.GET('/api/v1/projects/{projectId}/channels/{channelId}/messages', {
            params: { path: { projectId, channelId }, query: { limit: 100 } },
          }),
        )
      : { items: [], nextCursor: null },
  );
}

export function useTermsDraft(projectId: string, enabled: boolean) {
  return useApiQuery(['project', projectId, 'terms-draft', enabled], (client) =>
    enabled
      ? unwrap(client.GET('/api/v1/projects/{projectId}/terms/draft', path(projectId)))
      : Promise.resolve(null),
  );
}

export function useProposals(projectId: string) {
  return useApiQuery(['project', projectId, 'proposals'], (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/terms/proposals', {
        params: { path: { projectId }, query: { limit: 20 } },
      }),
    ),
  );
}

/** The agreement in force, or null before everyone has agreed to one. */
export function useAgreement(projectId: string) {
  return useApiQuery(['project', projectId, 'agreement'], async (client) => {
    const call = client.GET('/api/v1/projects/{projectId}/agreements/current', path(projectId));
    if ((await call).response.status === 404) return null;
    return unwrap(call);
  });
}

export function useCosts(projectId: string) {
  return useApiQuery(['project', projectId, 'costs'], (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/costs', {
        params: { path: { projectId }, query: { limit: 50 } },
      }),
    ),
  );
}

export function useMyContributions() {
  return useApiQuery(['contributions'], (client) =>
    unwrap(client.GET('/api/v1/me/contributions', { params: { query: { limit: 50 } } })),
  );
}

export function useCampaign(projectId: string) {
  return useApiQuery(['project', projectId, 'campaign'], async (client) => {
    const call = client.GET('/api/v1/projects/{projectId}/campaign', path(projectId));
    if ((await call).response.status === 404) return null;
    return unwrap(call);
  });
}

export function useOffers(projectId: string) {
  return useApiQuery(['project', projectId, 'offers'], (client) =>
    unwrap(client.GET('/api/v1/projects/{projectId}/offers', path(projectId))),
  );
}

export function usePayouts(projectId: string) {
  return useApiQuery(['project', projectId, 'payouts'], (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/payouts', {
        params: { path: { projectId }, query: { limit: 20 } },
      }),
    ),
  );
}

export function useMoney(projectId: string) {
  return useApiQuery(['project', projectId, 'money'], (client) =>
    unwrap(client.GET('/api/v1/projects/{projectId}/money', path(projectId))),
  );
}

/** Tasks someone's Claude Code proposed from the group chat, waiting for a person to decide. */
export function useTaskProposals(projectId: string) {
  return useApiQuery(['project', projectId, 'task-proposals'], (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/task-proposals', {
        params: { path: { projectId }, query: { status: 'pending', limit: 50 } },
      }),
    ),
  );
}
