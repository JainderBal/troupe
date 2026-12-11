import { type FormEvent, useState } from 'react';
import { unwrap } from '../../api/errors';
import { ifMatch } from '../../api/project';
import { useApiMutation, useApiQuery } from '../../api/queries';
import { Avatar } from '../../ui/avatar';
import { when } from '../../ui/format';
import { sayError } from '../../ui/say';

const ids = (projectId: string, taskId: string) => ({ params: { path: { projectId, taskId } } });

/** An ops task's checklist: tick items off, add more. */
export function ChecklistTab(props: { readonly projectId: string; readonly taskId: string }) {
  const { projectId, taskId } = props;
  const key = ['project', projectId, 'task', taskId, 'ops'] as const;
  const ops = useApiQuery(key, (client) =>
    unwrap(client.GET('/api/v1/projects/{projectId}/tasks/{taskId}/ops', ids(projectId, taskId))),
  );
  const [text, setText] = useState('');
  const add = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/tasks/{taskId}/checklist', {
          ...ids(projectId, taskId),
          body: { text: text.trim() },
        }),
      ),
    [key],
  );
  const tick = useApiMutation(
    (client, item: { id: string; done: boolean; version: number }) =>
      unwrap(
        client.PATCH('/api/v1/projects/{projectId}/tasks/{taskId}/checklist/{itemId}', {
          params: { path: { projectId, taskId, itemId: item.id }, header: ifMatch(item.version) },
          body: { done: !item.done },
        }),
      ),
    [key],
  );
  const items = ops.data?.checklist ?? [];
  const done = items.filter((i) => i.done).length;
  return (
    <div className="tk-pane">
      <p className="small muted">
        {done} of {items.length} done
      </p>
      <ul className="tk-check">
        {items.map((i) => (
          <li key={i.id}>
            <label>
              <input
                type="checkbox"
                checked={i.done}
                disabled={tick.isPending}
                onChange={() => tick.mutate(i)}
              />
              <span className={i.done ? 'done' : ''}>{i.text}</span>
            </label>
          </li>
        ))}
      </ul>
      <form
        className="ws-newtask"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (text.trim()) add.mutate(undefined, { onSuccess: () => setText('') });
        }}
      >
        <input
          className="inp"
          placeholder="Add an item, like Book the van"
          aria-label="New checklist item"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button className="btn line" type="submit" disabled={!text.trim() || add.isPending}>
          Add
        </button>
      </form>
      {(add.error ?? tick.error) && (
        <p className="help ws-err">{sayError(add.error ?? tick.error)}</p>
      )}
    </div>
  );
}

/** Files and links on a task: upload a file or add a link, and open what's there. */
export function FilesTab(props: { readonly projectId: string; readonly taskId: string }) {
  const { projectId, taskId } = props;
  const key = ['project', projectId, 'task', taskId, 'files'] as const;
  const files = useApiQuery(key, (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/tasks/{taskId}/attachments', ids(projectId, taskId)),
    ),
  );
  const [link, setLink] = useState('');
  const attach = (client: Parameters<Parameters<typeof useApiMutation>[0]>[0], assetId: string) =>
    unwrap(
      client.PUT('/api/v1/projects/{projectId}/tasks/{taskId}/attachments/{assetId}', {
        params: { path: { projectId, taskId, assetId } },
      }),
    );
  const addLink = useApiMutation(
    async (client) => {
      const asset = await unwrap(
        client.POST('/api/v1/projects/{projectId}/assets/links', {
          params: { path: { projectId } },
          body: { url: link.trim() },
        }),
      );
      return attach(client, asset.id);
    },
    [key],
  );
  const upload = useApiMutation(
    async (client, file: File) => {
      const started = await unwrap(
        client.POST('/api/v1/projects/{projectId}/assets/uploads', {
          params: { path: { projectId } },
          body: { filename: file.name, contentType: file.type || undefined, size: file.size },
        }),
      );
      const put = await fetch(started.upload.url, {
        method: 'PUT',
        headers: started.upload.headers as Record<string, string>,
        body: file,
      });
      if (!put.ok) throw new Error('The upload didn’t go through. Try again.');
      await unwrap(
        client.POST('/api/v1/projects/{projectId}/assets/{assetId}/complete', {
          params: { path: { projectId, assetId: started.asset.id } },
        }),
      );
      return attach(client, started.asset.id);
    },
    [key],
  );
  const open = useApiMutation((client, assetId: string) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/assets/{assetId}/download', {
        params: { path: { projectId, assetId } },
      }),
    ),
  );
  const items = files.data?.items ?? [];
  const failed = addLink.error ?? upload.error ?? open.error;
  return (
    <div className="tk-pane">
      {items.length === 0 && !files.isPending && (
        <p className="small muted">
          No files yet. Drafts, footage links and references go here, for the whole team.
        </p>
      )}
      <ul className="tk-files">
        {items.map((a) => (
          <li key={a.id}>
            {a.kind === 'link' && a.url ? (
              <a href={a.url} target="_blank" rel="noreferrer">
                {a.title}
              </a>
            ) : (
              <button
                className="linkish"
                type="button"
                disabled={a.status !== 'ready'}
                onClick={() =>
                  open.mutate(a.id, { onSuccess: (r) => window.open(r.url, '_blank') })
                }
              >
                {a.title}
              </button>
            )}
            <small className="muted">
              {a.kind === 'link' ? 'Link' : a.status === 'ready' ? a.file?.name : 'Uploading…'}
            </small>
          </li>
        ))}
      </ul>
      <form
        className="ws-newtask"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (link.trim()) addLink.mutate(undefined, { onSuccess: () => setLink('') });
        }}
      >
        <input
          className="inp"
          type="url"
          placeholder="Paste a link, like a Drive folder"
          aria-label="Link"
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <button className="btn line" type="submit" disabled={!link.trim() || addLink.isPending}>
          Add link
        </button>
        <label className="btn line">
          {upload.isPending ? 'Uploading…' : 'Upload a file'}
          <input
            type="file"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) upload.mutate(f);
              e.target.value = '';
            }}
          />
        </label>
      </form>
      {failed && <p className="help ws-err">{sayError(failed)}</p>}
    </div>
  );
}

/** Notes on a task: what the team, or their Claude Code, wants to keep. */
export function NotesTab(props: { readonly projectId: string; readonly taskId: string }) {
  const { projectId, taskId } = props;
  const key = ['project', projectId, 'task', taskId, 'notes'] as const;
  const notes = useApiQuery(key, (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/tasks/{taskId}/notes', {
        params: { path: { projectId, taskId }, query: { limit: 50 } },
      }),
    ),
  );
  const [body, setBody] = useState('');
  const add = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/tasks/{taskId}/notes', {
          ...ids(projectId, taskId),
          body: { body: body.trim() },
        }),
      ),
    [key],
  );
  const items = notes.data?.items ?? [];
  return (
    <div className="tk-pane">
      {items.length === 0 && !notes.isPending && (
        <p className="small muted">
          No notes yet. Decisions, timings and anything worth keeping go here.
        </p>
      )}
      {items.map((n) => (
        <div className="tk-note" key={n.id}>
          <Avatar id={n.author?.userId ?? n.id} url={n.author?.avatarUrl ?? null} size="xs" />
          <div>
            <small className="muted">
              {n.author?.displayName ?? 'Someone'}
              {n.via === 'claude_code' ? ' via Claude Code' : ''} · {when(n.createdAt)}
            </small>
            <p>{n.body}</p>
          </div>
        </div>
      ))}
      <form
        className="tk-note-new"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (body.trim()) add.mutate(undefined, { onSuccess: () => setBody('') });
        }}
      >
        <textarea
          className="inp"
          rows={3}
          placeholder="Add a note"
          aria-label="New note"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <button className="btn line sm" type="submit" disabled={!body.trim() || add.isPending}>
          Add the note
        </button>
      </form>
      {add.isError && <p className="help ws-err">{sayError(add.error)}</p>}
    </div>
  );
}
