import { Conflict } from '../domain/errors.js';
import type { Invitation, InvitationStatus } from '../domain/invitations.js';

export interface ProjectInvitationsQuery {
  readonly status: InvitationStatus | null;
  /** Start after the invitation with this id (lists run newest first). */
  readonly after: string | null;
  readonly limit: number;
}

/** Who an open invitation is for: a user, or an address not yet claimed. */
export type InviteeKey = { readonly userId: string } | { readonly email: string };

export interface InvitationRepository {
  /** @throws Conflict `invitation_exists` when the invitee already has an open invitation */
  insert(invitation: Invitation): Promise<void>;
  get(id: string): Promise<Invitation | null>;
  getByTokenHash(tokenHash: string): Promise<Invitation | null>;
  /** @throws NotFound; Conflict `invitation_exists` as for `insert` (a claim) */
  update(invitation: Invitation): Promise<void>;
  /** Suggested or pending invitations of the project. */
  countOpen(projectId: string): Promise<number>;
  /** The invitee's open invitation to the project, if any. */
  findOpen(projectId: string, invitee: InviteeKey): Promise<Invitation | null>;
  /** Newest first, up to `limit + 1`. */
  listForProject(projectId: string, query: ProjectInvitationsQuery): Promise<Invitation[]>;
  /** Pending invitations addressed to the user, newest first. */
  listPendingForUser(userId: string): Promise<Invitation[]>;
  /** Every invitation to the address, compared in lowercase, in any status, newest first (#58). */
  listForEmail(email: string): Promise<Invitation[]>;
  /** Deletes every invitation to the address, open ones too, and returns how many (#58). */
  deleteForEmail(email: string): Promise<number>;
  /**
   * Marks open invitations past their expiry as expired, up to `limit`, and returns them. Only
   * inside `uow.run`.
   */
  expireDue(now: Date, limit: number): Promise<Invitation[]>;
  /**
   * Deletes the invitations that closed (accepted, declined, revoked or expired) before `before`,
   * by their last change, and returns how many (#58).
   */
  purgeClosedBefore(before: Date): Promise<number>;
}

export function invitationExists(): Conflict {
  return new Conflict('invitation_exists', 'This person already has an open invitation.');
}
