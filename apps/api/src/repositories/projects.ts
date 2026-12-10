import type { Membership, Project, ProjectStatus, Role } from '../domain/projects.js';
import type { User } from '../domain/users.js';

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
  /** The projects with these ids that exist, in no particular order. */
  getMany(ids: readonly string[]): Promise<Project[]>;
  /** The project whose page token this is, in any page status (#92). */
  getByPageToken(token: string): Promise<Project | null>;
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

/** A current member, with their user record. */
export interface MemberListing {
  readonly membership: Membership;
  readonly user: User;
}

/**
 * Memberships (#13, #14). Only current memberships (`leftAt` null) are found, counted or listed;
 * ended ones stay stored for what points at them.
 */
export interface MembershipRepository {
  /**
   * @throws Conflict `membership_exists` when the user has a membership of the project, current
   *   or ended
   */
  insert(membership: Membership): Promise<void>;
  /** The user's current membership of the project. */
  get(projectId: string, userId: string): Promise<Membership | null>;
  /** The user's membership row in the project, current or ended: rejoining reuses it. */
  getIncludingEnded(projectId: string, userId: string): Promise<Membership | null>;
  /** A current membership of the project, by its id. */
  getById(projectId: string, membershipId: string): Promise<Membership | null>;
  /** The current membership of the project that holds this referral code (#14, #92). */
  getByRefCode(projectId: string, refCode: string): Promise<Membership | null>;
  /** Saves a changed role or page choice, or the end of a membership. @throws NotFound */
  update(membership: Membership): Promise<void>;
  /** Current members. */
  count(projectId: string): Promise<number>;
  /** Current owners. */
  countOwners(projectId: string): Promise<number>;
  /** Current members with their user records, earliest joined first. */
  list(projectId: string): Promise<MemberListing[]>;
  /** The user's current memberships, in project id order. */
  listForUser(userId: string): Promise<Membership[]>;
  /** Every membership the user had, ended ones too, the earliest joined first (#58). */
  historyOf(userId: string): Promise<Membership[]>;
  /** Whether both users are current members of one project (#89). */
  shareProject(userId: string, otherUserId: string): Promise<boolean>;
}
