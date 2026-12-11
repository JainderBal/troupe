import type { components } from '@troupe/client';
import { useState } from 'react';
import { Link, NavLink, Outlet, useOutletContext, useParams } from 'react-router';
import { useMembers, usePitchPage, useProject, pagePath } from '../../api/project';
import { useMe, useProjects } from '../../api/queries';
import { useSession } from '../../api/session';
import { Avatar, tintOf } from '../../ui/avatar';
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

function AppHeader(props: { readonly drawer: boolean; readonly toggleDrawer: () => void }) {
  const { mode, signOut, who } = useSession();
  const me = useMe();
  const [open, setOpen] = useState(false);
  return (
    <header className="ahead" id="ahead">
      <button
        className="ibtn ah-menu"
        type="button"
        aria-label="Projects and pages"
        aria-expanded={props.drawer}
        onClick={props.toggleDrawer}
      >
        <Icon name="menu" />
      </button>
      <Link className="brand" to="/" aria-label="Troupe, your projects">
        <Mark />
        troupe
      </Link>
      <div className="ah-end">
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
              <Link to="/settings" onClick={() => setOpen(false)}>
                Profile and settings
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
  const page = usePitchPage(project.id);
  const people = members.data?.items.length;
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
          {nav(`/projects/${project.id}/people`, 'users', 'People', people)}
          {page.data?.status === 'open' && page.data.url && (
            <Link to={pagePath(page.data.url)}>
              <Icon name="globe" />
              Project page
            </Link>
          )}
        </nav>
      </div>
    </aside>
  );
}
