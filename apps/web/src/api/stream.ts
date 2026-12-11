import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { API_URL } from '../env';
import { unwrap } from './errors';
import { useSession } from './session';

/**
 * Keeps a project's screens live: opens its event stream and, on each event (a message, a task
 * moving, someone's Claude Code posting), asks the project's reads again. A dropped stream opens
 * again after a few seconds with a new ticket, resuming after the last event seen.
 */
export function useProjectStream(projectId: string): void {
  const { client, who } = useSession();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (typeof who !== 'string') return;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let last: string | null = null;
    let stopped = false;

    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: ['as', who, 'project', projectId] });
      // What you owe toward a cost is yours, not the project's, but it changes with the project.
      void queryClient.invalidateQueries({ queryKey: ['as', who, 'contributions'] });
      void queryClient.invalidateQueries({ queryKey: ['as', who, 'notifications'] });
    };

    const open = async () => {
      try {
        const { ticket } = await unwrap(client.POST('/api/v1/realtime/tickets'));
        if (stopped) return;
        const url = new URL(`${API_URL}/api/v1/realtime/projects/${projectId}/stream`);
        url.searchParams.set('ticket', ticket);
        if (last) url.searchParams.set('lastEventId', last);
        source = new EventSource(url);
        source.onmessage = (event) => {
          last = event.lastEventId || last;
          refresh();
        };
        source.addEventListener('closed', () => reconnect());
        source.onerror = () => reconnect();
      } catch {
        reconnect();
      }
    };
    const reconnect = () => {
      source?.close();
      source = null;
      if (stopped) return;
      clearTimeout(retry);
      retry = setTimeout(() => void open(), 3000);
    };

    void open();
    return () => {
      stopped = true;
      clearTimeout(retry);
      source?.close();
    };
  }, [client, who, projectId, queryClient]);
}
