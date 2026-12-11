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
  const [by, setBy] = useState<'status' | 'date'>('status');
  const go = (t: Task) => void navigate(`/projects/${project.id}/tasks/${t.id}`);

  return (
    <div className="view board on" data-view="board">
      <div className="vhead">
        <div className="grow">
          <h1>Board</h1>
        </div>
        <div className="bdt-seg" role="group" aria-label="Show the board">
          <button type="button" aria-pressed={by === 'status'} onClick={() => setBy('status')}>
            By status
          </button>
          <button type="button" aria-pressed={by === 'date'} onClick={() => setBy('date')}>
            By date
          </button>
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
        {by === 'date' ? (
          <Timeline items={items} name={name} go={go} />
        ) : (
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
                        if (e.key === 'Enter')
                          void navigate(`/projects/${project.id}/tasks/${t.id}`);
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
        )}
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
        if (title.trim())
          add.mutate(undefined, {
            onSuccess: () => {
              setTitle('');
              setAssignee('');
              setDue('');
            },
          });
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

const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Tasks by due day, like a calendar list: overdue first, then each day, then the ones with no date. */
function Timeline(props: {
  readonly items: readonly Task[];
  readonly name: (id: string | null) => string | undefined;
  readonly go: (t: Task) => void;
}) {
  const [today] = useState(() => isoDay(new Date()));
  const [tomorrow] = useState(() => isoDay(new Date(Date.now() + 86_400_000)));
  const dated = props.items
    .filter((t) => t.dueDate)
    .sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1));
  const overdue = dated.filter((t) => t.dueDate! < today && t.status !== 'done');
  const days = new Map<string, Task[]>();
  for (const t of dated) {
    if (overdue.includes(t)) continue;
    days.set(t.dueDate!, [...(days.get(t.dueDate!) ?? []), t]);
  }
  const undated = props.items.filter((t) => !t.dueDate && t.status !== 'done');
  const label = (d: string) =>
    d === today
      ? `Today, ${shortDate(d)}`
      : d === tomorrow
        ? `Tomorrow, ${shortDate(d)}`
        : shortDate(d);
  const group = (key: string, title: string, list: readonly Task[], tone?: string) => (
    <section className={`bdt-day${tone ? ` ${tone}` : ''}`} key={key}>
      <h2>{title}</h2>
      {list.map((t) => (
        <button
          type="button"
          className={`bdt-task${t.status === 'done' ? ' done' : ''}`}
          key={t.id}
          onClick={() => props.go(t)}
        >
          <span className="ref">{t.ref}</span>
          <b>{t.title}</b>
          <span className="bdt-who">
            {t.assigneeId ? <Avatar id={t.assigneeId} size="xs" /> : null}
            {props.name(t.assigneeId) ?? 'Nobody yet'}
          </span>
          <span className="muted">{STATUS[t.status]}</span>
        </button>
      ))}
    </section>
  );
  if (props.items.length === 0) return <p className="muted ws-note">No tasks yet.</p>;
  return (
    <div className="bdt-list">
      {overdue.length > 0 && group('overdue', 'Overdue', overdue, 'late')}
      {[...days].map(([d, list]) => group(d, label(d), list, d === today ? 'today' : undefined))}
      {undated.length > 0 && group('none', 'No due date', undated)}
    </div>
  );
}
