import type { components } from '@troupe/client';
import { useState } from 'react';
import { Link, NavLink, Outlet, useOutletContext, useParams } from 'react-router';
import {
  useApplications,
  useMembers,
  usePermissions,
  useProject,
  useTaskProposals,
  useTasks,
} from '../../api/project';
import { shortDate } from '../../ui/format';
import { useProjectStream } from '../../api/stream';
import { useMe, useProjects } from '../../api/queries';
import { useSession } from '../../api/session';
import { Avatar, tintOf } from '../../ui/avatar';
import { Bell } from '../bell';
import { Icon } from '../../ui/icon';
import { Mark } from '../../ui/mark';
import { sayError } from '../../ui/say';

type Project = components['schemas']['Project'];

const STATUS: Readonly<Record<Project['status'], string>> = {
  forming: 'Agreeing on terms',
  active: 'Active',
  done: 'Done',
  cancelled: 'Cancelled',
};

export interface WorkspaceContext {
  readonly project: Project;
}

/** The project a view inside the workspace belongs to. */
export function useWorkspace(): WorkspaceContext {
  return useOutletContext<WorkspaceContext>();
}

/** The workspace: the app header, your projects down the rail, this project's pages, then the view. */
export function Workspace() {
  const { projectId = '' } = useParams();
  const project = useProject(projectId);
  const [drawer, setDrawer] = useState(false);
  useProjectStream(projectId);

  return (
    <section className={`screen app on${drawer ? ' drawer' : ''}`} id="s-app">
      <AppHeader drawer={drawer} toggleDrawer={() => setDrawer(!drawer)} />
      <Rail current={projectId} />
      {project.data ? (
        <>
          <Sidebar project={project.data} />
          <div className="main" id="main" onClick={() => setDrawer(false)}>
            <Outlet context={{ project: project.data } satisfies WorkspaceContext} />
          </div>
        </>
      ) : (
        <div className="main" id="main">
          <div className="view on">
            <div className="feed">
              <div className="empty ws-state">
                {project.isError ? (
                  <>
                    <b>This project didn’t open</b>
                    <span>{sayError(project.error)}</span>
                    <Link className="btn line sm" to="/">
                      Your projects
                    </Link>
                  </>
                ) : (
                  <span className="muted">Loading…</span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export function AppHeader(props: {
  readonly drawer?: boolean;
  readonly toggleDrawer?: () => void;
}) {
  const { mode, signOut, who } = useSession();
  const me = useMe();
  const [open, setOpen] = useState(false);
  return (
    <header className="ahead" id="ahead">
      <button
        className="ibtn ah-menu"
        type="button"
        aria-label="Projects and pages"
        aria-expanded={props.drawer ?? false}
        onClick={props.toggleDrawer}
      >
        <Icon name="menu" />
      </button>
      <Link className="brand" to="/" aria-label="Troupe, your projects">
        <Mark />
        troupe
      </Link>
      <div className="ah-end">
        <Bell />
        <div className="ah-item">
          <button
            className="ah-me"
            type="button"
            aria-expanded={open}
            aria-controls="pop-me"
            aria-label="Your account"
            onClick={() => setOpen(!open)}
          >
            <Avatar id={me.data?.id ?? who ?? 'me'} />
          </button>
          <div className="pop" id="pop-me" hidden={!open}>
            <div className="pop-me">
              <Avatar id={me.data?.id ?? who ?? 'me'} size="lg" />
              <span>
                <b>{me.data?.displayName ?? '…'}</b>
                {me.data?.handle && <small>@{me.data.handle}</small>}
              </span>
            </div>
            <nav className="menu" aria-label="Your account">
              <Link to="/settings/profile" onClick={() => setOpen(false)}>
                Profile and settings
              </Link>
              <Link to="/credits" onClick={() => setOpen(false)}>
                Your credits
              </Link>
              <button type="button" onClick={() => void signOut()}>
                {mode === 'dev' ? 'Switch person' : 'Sign out'}
              </button>
            </nav>
          </div>
        </div>
      </div>
    </header>
  );
}

/** Your projects as squares, each in its own colour with its first letter, then New pitch. */
export function Rail(props: { readonly current?: string }) {
  const projects = useProjects();
  return (
    <nav className="rail" id="rail" aria-label="Your projects">
      {projects.data?.items.map((p) => (
        <Link
          key={p.id}
          className={`sq ws-sq${p.id === props.current ? ' on' : ''}`}
          to={`/projects/${p.id}`}
          style={{ ['--t' as string]: tintOf(p.id) }}
          title={p.title}
          aria-label={p.title}
          aria-current={p.id === props.current ? 'page' : undefined}
        >
          {p.title.trim().charAt(0).toUpperCase()}
        </Link>
      ))}
      <Link
        className="sq add"
        to="/new"
        title="Pitch a new project"
        aria-label="Pitch a new project"
      >
        <Icon name="plus" />
      </Link>
    </nav>
  );
}

function Sidebar(props: { readonly project: Project }) {
  const { project } = props;
  const members = useMembers(project.id);
  const tasks = useTasks(project.id);
  const permissions = usePermissions(project.id);
  const canReview = permissions.data?.actions.some((a) => a === 'application.read') ?? false;
  const applications = useApplications(project.id, canReview);
  const waiting = applications.data?.items.filter((a) => a.status === 'open').length;
  const proposed = useTaskProposals(project.id).data?.items.length;
  const me = useMe();
  const people = members.data?.items.length;
  const mine = (tasks.data?.items ?? []).filter(
    (t) => t.assigneeId === me.data?.id && t.status !== 'done',
  );
  const open = tasks.data?.items.filter((t) => t.status !== 'done').length;
  const nav = (
    to: string,
    icon: Parameters<typeof Icon>[0]['name'],
    label: string,
    count?: number,
  ) => (
    <NavLink to={to} end>
      <Icon name={icon} />
      {label}
      {count !== undefined && <span className="count">{count}</span>}
    </NavLink>
  );
  return (
    <aside className="side" id="side" aria-label="This project">
      <div className="side-proj">
        <div className="cover ws-cover" style={{ ['--t' as string]: tintOf(project.id) }}>
          {project.title.trim().charAt(0).toUpperCase()}
        </div>
        <h2>{project.title}</h2>
        <p>
          <span className="dot" />
          {STATUS[project.status]}
          {people !== undefined && `, ${people} ${people === 1 ? 'person' : 'people'}`}
        </p>
      </div>
      <div className="side-scroll">
        <nav className="nav" aria-label="This project">
          {nav(
            `/projects/${project.id}/chat`,
            'message-circle',
            'Group chat',
            proposed || undefined,
          )}
          {nav(`/projects/${project.id}/board`, 'square-kanban', 'Board', open)}
          {nav(`/projects/${project.id}/people`, 'users', 'People', people)}
          {nav(`/projects/${project.id}/terms`, 'handshake', 'Terms and money')}
          {nav(`/projects/${project.id}/costs`, 'hand-coins', 'Costs')}
          {nav(`/projects/${project.id}/money`, 'banknote', 'Money')}
          {nav(`/projects/${project.id}/page`, 'globe', 'Project page')}
          {canReview &&
            nav(
              `/projects/${project.id}/applications`,
              'inbox',
              'Applications',
              waiting || undefined,
            )}
        </nav>
        <div className="side-sec">
          My tasks{mine.length > 0 && <span className="count">{mine.length}</span>}
        </div>
        <nav className="nav threads" aria-label="My tasks">
          {mine.map((t) => (
            <NavLink key={t.id} to={`/projects/${project.id}/tasks/${t.id}`}>
              <span className="tt">
                {t.ref} {t.title}
                <small>{t.dueDate ? `Due ${shortDate(t.dueDate)}` : 'No due date'}</small>
              </span>
            </NavLink>
          ))}
        </nav>
        {mine.length === 0 && (
          <p className="side-hint">If a task gets assigned to you, it will show up here.</p>
        )}
      </div>
    </aside>
  );
}
