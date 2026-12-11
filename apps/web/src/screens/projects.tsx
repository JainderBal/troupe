import type { components } from '@troupe/client';
import { Link, Navigate } from 'react-router';
import { AppHeader } from './workspace/frame';
import { ApiError } from '../api/errors';
import { useProjects } from '../api/queries';

type Project = components['schemas']['Project'];

const STATUS: Readonly<Record<Project['status'], string>> = {
  forming: 'Agreeing on terms',
  active: 'Working',
  done: 'Done',
  cancelled: 'Cancelled',
};

const ROLE: Readonly<Record<Project['role'], string>> = {
  owner: 'Owner',
  member: 'Member',
  joining: 'Joining',
};

/** Where `/` goes: your first project's workspace, or this list when you're in none yet. */
export function HomeScreen() {
  const projects = useProjects();
  const first = projects.data?.items[0];
  if (first) return <Navigate to={`/projects/${first.id}`} replace />;
  return <ProjectsScreen />;
}

/** The projects you're in, and a way to pitch one. */
export function ProjectsScreen() {
  const projects = useProjects();

  return (
    <div className="home">
      <AppHeader />
      <main className="home-main">
        <h1>Your projects</h1>
        {projects.isPending ? (
          <p className="muted">Loading…</p>
        ) : projects.isError ? (
          <p className="home-err" role="alert">
            {projects.error instanceof ApiError
              ? projects.error.message
              : 'Your projects didn’t load. Check your connection, then reload.'}
          </p>
        ) : projects.data.items.length === 0 ? (
          <div className="empty">
            <b>No projects yet</b>
            <span>Pitch one, or open a project page someone sent you and apply.</span>
            <Link className="btn accent sm" to="/new">
              Pitch a project
            </Link>
          </div>
        ) : (
          <ul className="home-list">
            {projects.data.items.map((project) => (
              <li key={project.id}>
                <span className="grow">
                  <b>{project.title}</b>
                  <span className="muted">{STATUS[project.status]}</span>
                </span>
                <span className="st">{ROLE[project.role]}</span>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
