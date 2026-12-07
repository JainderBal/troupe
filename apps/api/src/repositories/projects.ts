import type { Membership, Project, ProjectStatus, Role } from '../domain/projects.js';

/** A project with the role a user has in it. */
export interface MemberProject {
  readonly project: Project;
  readonly role: Role;
}

export interface MemberProjectsQuery {
  /** Only projects in this state, or every state. */
  readonly status: ProjectStatus | null;
  /** Start after the project with this id (lists run newest first; ids are UUIDv7). */
  readonly after: string | null;
  readonly limit: number;
}

export interface ProjectRepository {
  insert(project: Project): Promise<void>;
  get(id: string): Promise<Project | null>;
  /** Loads and locks the project until the unit ends. Only inside `uow.run`. */
  getForUpdate(id: string): Promise<Project | null>;
  /** @throws NotFound when there is no such project. */
  update(project: Project): Promise<void>;
  /** Deletes the project and its memberships. */
  delete(id: string): Promise<void>;
  /**
   * The user's projects, newest first, after `after`: up to `limit + 1`, so the caller can tell
   * whether another page exists.
   */
  listForMember(userId: string, query: MemberProjectsQuery): Promise<MemberProject[]>;
}

export interface MembershipRepository {
  /** @throws Conflict `membership_exists` when the user is already a member. */
  insert(membership: Membership): Promise<void>;
  /** The user's membership of the project, if they are a member. */
  get(projectId: string, userId: string): Promise<Membership | null>;
  count(projectId: string): Promise<number>;
}
