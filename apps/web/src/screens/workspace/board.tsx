import type { components } from '@troupe/client';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { unwrap } from '../../api/errors';
import { useMembers, usePermissions, useTasks } from '../../api/project';
import { useApiMutation } from '../../api/queries';
import { Avatar } from '../../ui/avatar';
import { shortDate } from '../../ui/format';
import { sayError } from '../../ui/say';
import { useWorkspace } from './frame';

type Task = components['schemas']['Task'];

export const STATUS: Readonly<Record<Task['status'], string>> = {
  todo: 'To do',
  in_progress: 'Doing',
  blocked: 'Blocked',
  in_review: 'In review',
  done: 'Done',
};

/** Every task by status, and a quick way to add one. */
export function BoardView() {
  const { project } = useWorkspace();
  const tasks = useTasks(project.id);
  const members = useMembers(project.id);
  const permissions = usePermissions(project.id);
  const navigate = useNavigate();
  const canCreate = permissions.data?.actions.some((a) => a === 'task.create') ?? false;
  const name = (id: string | null) => members.data?.items.find((m) => m.userId === id)?.displayName;
  const items = tasks.data?.items ?? [];
  const open = items.filter((t) => t.status !== 'done').length;

  return (
    <div className="view board on" data-view="board">
      <div className="vhead">
        <div className="grow">
          <h1>Board</h1>
        </div>
        <span className="vcount">{open} open</span>
      </div>
      <div className="feed">
        {canCreate && <NewTask projectId={project.id} />}
        {!canCreate && project.status === 'forming' && (
          <p className="muted ws-note">
            Tasks open once everyone agrees to the terms and the work starts.
          </p>
        )}
        <div className="cols">
          {(Object.keys(STATUS) as Task['status'][]).map((s) => {
            const col = items.filter((t) => t.status === s);
            return (
              <div className="col" key={s}>
                <div className="col-h">
                  {STATUS[s]}
                  <small>{col.length}</small>
                </div>
                {col.map((t) => (
                  <article
                    className="kcard"
                    key={t.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => void navigate(`/projects/${project.id}/tasks/${t.id}`)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void navigate(`/projects/${project.id}/tasks/${t.id}`);
                    }}
                  >
                    <span className="ref">{t.ref}</span>
                    <b>{t.title}</b>
                    <div className="kcard-f">
                      {t.assigneeId ? <Avatar id={t.assigneeId} size="xs" /> : null}
                      <span>{name(t.assigneeId) ?? 'Nobody yet'}</span>
                      {t.dueDate && <span className="muted">{shortDate(t.dueDate)}</span>}
                    </div>
                  </article>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function NewTask(props: { readonly projectId: string }) {
  const members = useMembers(props.projectId);
  const [title, setTitle] = useState('');
  const [assignee, setAssignee] = useState('');
  const [due, setDue] = useState('');
  const add = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/tasks', {
          params: { path: { projectId: props.projectId } },
          body: {
            title: title.trim(),
            assigneeId: assignee || null,
            ...(due ? { dueDate: due } : {}),
          },
        }),
      ),
    [['project', props.projectId, 'tasks']],
  );
  return (
    <form
      className="ws-newtask"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) add.mutate(undefined, { onSuccess: () => setTitle('') });
      }}
    >
      <input
        className="inp"
        placeholder="A new task, like Cut the 60-second trailer"
        aria-label="New task"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <select
        className="inp"
        aria-label="Who does it"
        value={assignee}
        onChange={(e) => setAssignee(e.target.value)}
      >
        <option value="">Nobody yet</option>
        {members.data?.items.map((m) => (
          <option key={m.userId} value={m.userId}>
            {m.displayName}
          </option>
        ))}
      </select>
      <input
        className="inp"
        type="date"
        aria-label="Due"
        value={due}
        onChange={(e) => setDue(e.target.value)}
      />
      <button className="btn accent" type="submit" disabled={!title.trim() || add.isPending}>
        Add task
      </button>
      {add.isError && <p className="help ws-err">{sayError(add.error)}</p>}
    </form>
  );
}
