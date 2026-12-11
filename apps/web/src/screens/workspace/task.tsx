import { useEffect, useState } from 'react';
import { ChecklistTab, FilesTab, NotesTab } from './task-tabs';
import { Link, useParams } from 'react-router';
import { unwrap } from '../../api/errors';
import { ifMatch, useChannel, useMembers, useTask, useTaskCommand } from '../../api/project';
import { useApiMutation, useApiQuery } from '../../api/queries';
import { Avatar } from '../../ui/avatar';
import { shortDate, when } from '../../ui/format';
import { Icon } from '../../ui/icon';
import { sayError } from '../../ui/say';
import { STATUS } from './board';
import { TaskCosts } from './costs';
import { Feed } from './feed';
import { useWorkspace } from './frame';
import { copyText } from '../../ui/copy';

/** One task: its thread, where people and their Claude Code post, and how to work on it. */
export function TaskView() {
  const { project } = useWorkspace();
  const { taskId = '' } = useParams();
  const task = useTask(project.id, taskId);
  const channel = useChannel(project.id, taskId);
  const members = useMembers(project.id);
  const [tab, setTab] = useState<'thread' | 'cc' | 'check' | 'files' | 'notes'>('thread');
  const move = useApiMutation(
    (client, status: keyof typeof STATUS) =>
      unwrap(
        client.PATCH('/api/v1/projects/{projectId}/tasks/{taskId}', {
          params: {
            path: { projectId: project.id, taskId },
            header: ifMatch(task.data?.version ?? 0),
          },
          body: { status },
        }),
      ),
    [['project', project.id]],
  );

  if (!task.data) {
    return (
      <div className="view tk on">
        <div className="empty ws-state">
          {task.isError ? <b>{sayError(task.error)}</b> : <span className="muted">Loading…</span>}
        </div>
      </div>
    );
  }
  const t = task.data;
  const who = members.data?.items.find((m) => m.userId === t.assigneeId);

  return (
    <div className="view tk on" data-view="task">
      <header className="tk-h">
        <Link className="ibtn" to={`/projects/${project.id}/board`} aria-label="Back to the board">
          <Icon name="arrow-left" />
        </Link>
        <nav className="crumbs" aria-label="Breadcrumb">
          <Link to={`/projects/${project.id}/board`}>Board</Link>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{t.ref}</span>
        </nav>
        <span className="grow" />
      </header>
      <div className="tk-grid">
        <div className="tk-main">
          <div className="tk-top">
            <div className="th-title">
              <h1>{t.title}</h1>
            </div>
            <div className="tk-props">
              <span className="tk-prop">{STATUS[t.status]}</span>
              <span className="tk-prop">
                {t.dueDate ? `Due ${shortDate(t.dueDate)}` : 'No due date'}
              </span>
              <span className="tk-prop">
                {who ? (
                  <>
                    <Avatar id={who.userId} size="xs" />
                    {who.displayName}
                  </>
                ) : (
                  'Nobody yet'
                )}
              </span>
            </div>
          </div>
          <div className="tabs" role="tablist" aria-label={t.ref}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'thread'}
              onClick={() => setTab('thread')}
            >
              Thread
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'cc'}
              onClick={() => setTab('cc')}
            >
              Claude Code
            </button>
            {t.kind === 'ops' && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'check'}
                onClick={() => setTab('check')}
              >
                Checklist
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'files'}
              onClick={() => setTab('files')}
            >
              Files
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'notes'}
              onClick={() => setTab('notes')}
            >
              Notes
            </button>
          </div>
          <div className="tk-body chatty ws-tkbody" role="tabpanel">
            {tab === 'thread' ? (
              <Feed
                projectId={project.id}
                channelId={channel.data?.id}
                placeholder={`Message ${t.ref}`}
                empty="No messages yet. Everyone in the project can post here, and so can their Claude Code."
                after={<TaskCosts projectId={project.id} taskId={taskId} />}
              />
            ) : tab === 'cc' ? (
              <ClaudeCodeTab projectId={project.id} taskId={taskId} />
            ) : tab === 'check' ? (
              <ChecklistTab projectId={project.id} taskId={taskId} />
            ) : tab === 'files' ? (
              <FilesTab projectId={project.id} taskId={taskId} />
            ) : (
              <NotesTab projectId={project.id} taskId={taskId} />
            )}
          </div>
        </div>
        <aside className="tk-side" aria-label="Details">
          <div className="field">
            <label htmlFor="tk-status">Status</label>
            <select
              className="inp"
              id="tk-status"
              value={t.status}
              disabled={move.isPending}
              onChange={(e) => move.mutate(e.target.value as keyof typeof STATUS)}
            >
              {(Object.keys(STATUS) as (keyof typeof STATUS)[]).map((s) => (
                <option key={s} value={s}>
                  {STATUS[s]}
                </option>
              ))}
            </select>
            {move.isError && <p className="help ws-err">{sayError(move.error)}</p>}
          </div>
          {t.description && <p className="ws-desc">{t.description}</p>}
        </aside>
      </div>
    </div>
  );
}

function ClaudeCodeTab(props: { readonly projectId: string; readonly taskId: string }) {
  const command = useTaskCommand(props.projectId, props.taskId);
  const [copied, setCopied] = useState(false);
  return (
    <div className="ws-ccwrap">
      <Sessions projectId={props.projectId} taskId={props.taskId} />
      <div className="empty ws-cc">
        <b>Work on this in Claude Code</b>
        <span>
          Start yours in a terminal, in the folder with your files. What it posts shows up in the
          thread as it works, marked via Claude Code.
        </span>
        {command.data && (
          <div className="cmd cmd-wide">
            <code>{command.data.command}</code>
            <button
              className="btn xs"
              type="button"
              onClick={() => void copyText(command.data.command).then(setCopied)}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        )}
        <span className="small muted">
          Connect your Claude Code once, in <Link to="/settings">Settings</Link>.
        </span>
      </div>
    </div>
  );
}

const DID: Readonly<Record<string, string>> = {
  start_work: 'started the work',
  post_update: 'posted an update',
  finish_work: 'finished the work',
  set_task_status: 'moved the task',
  get_task_brief: 'read the task',
  get_project_context: 'read the project',
  read_chat: 'read the chat',
  post_to_chat: 'posted in the chat',
  add_note: 'added a note',
  read_notes: 'read the notes',
  request_upload: 'started an upload',
  complete_upload: 'uploaded a file',
  submit_deliverable: 'handed in the work',
  propose_cost_split: 'proposed a cost',
  propose_tasks: 'proposed tasks',
  list_my_tasks: 'looked at its tasks',
};

/** Each person's Claude Code on this task: working now, idle or finished, and what it last did. */
function Sessions(props: { readonly projectId: string; readonly taskId: string }) {
  const { projectId, taskId } = props;
  const activity = useApiQuery(['project', projectId, 'agent-activity'], (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/agent-activity', {
        params: { path: { projectId }, query: { limit: 50 } },
      }),
    ),
  );
  const { refetch } = activity;
  useEffect(() => {
    const t = setInterval(() => void refetch(), 15_000);
    return () => clearInterval(t);
  }, [refetch]);
  const mine = (activity.data?.items ?? []).filter((a) => a.task.id === taskId);
  if (mine.length === 0) return null;
  return (
    <div className="ccs">
      {mine.map((a) => (
        <div className={`ccs-row ${a.status}`} key={a.id}>
          <Avatar id={a.person?.userId ?? a.id} url={a.person?.avatarUrl ?? null} size="xs" />
          <div>
            <b>{a.person ? `${a.person.displayName}’s Claude Code` : 'Claude Code'}</b>
            <span>
              {a.status === 'working' ? (
                <>
                  <span className="pulse" aria-hidden="true" /> Working now
                </>
              ) : a.status === 'idle' ? (
                'Idle'
              ) : (
                'Finished'
              )}
              {' · '}
              {a.toolCallCount} {a.toolCallCount === 1 ? 'step' : 'steps'}
              {a.lastTool ? `, last ${DID[a.lastTool] ?? a.lastTool.replaceAll('_', ' ')}` : ''}
              {' · '}
              {when(a.status === 'finished' && a.finishedAt ? a.finishedAt : a.lastSeenAt)}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}
