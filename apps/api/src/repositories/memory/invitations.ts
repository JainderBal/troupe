import { NotFound } from '../../domain/errors.js';
import { type Invitation, isOpen } from '../../domain/invitations.js';
import {
  invitationExists,
  type InvitationRepository,
  type InviteeKey,
  type ProjectInvitationsQuery,
} from '../invitations.js';
import { UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';
import type { MemoryUnitOfWork } from './unit-of-work.js';

function matches(invitation: Invitation, invitee: InviteeKey): boolean {
  return 'userId' in invitee
    ? invitation.inviteeUserId === invitee.userId
    : invitation.inviteeEmail === invitee.email;
}

function newestFirst(a: Invitation, b: Invitation): number {
  return a.id < b.id ? 1 : -1;
}

export class MemoryInvitationRepository implements InvitationRepository {
  readonly #rows: MemoryTable<Invitation>;
  readonly #uow: MemoryUnitOfWork;

  constructor(store: MemoryStore, uow: MemoryUnitOfWork) {
    this.#rows = new MemoryTable(store, 'invitations');
    this.#uow = uow;
  }

  insert(invitation: Invitation): Promise<void> {
    if (this.#clashes(invitation)) return Promise.reject(invitationExists());
    this.#rows.insert(invitation);
    return Promise.resolve();
  }

  get(id: string): Promise<Invitation | null> {
    return Promise.resolve(this.#rows.get(id));
  }

  getByTokenHash(tokenHash: string): Promise<Invitation | null> {
    return Promise.resolve(this.#rows.all().find((row) => row.tokenHash === tokenHash) ?? null);
  }

  update(invitation: Invitation): Promise<void> {
    if (this.#clashes(invitation)) return Promise.reject(invitationExists());
    if (this.#rows.update(invitation)) return Promise.resolve();
    return Promise.reject(new NotFound('invitation_not_found', 'Invitation not found.'));
  }

  countOpen(projectId: string): Promise<number> {
    return Promise.resolve(
      this.#rows.all().filter((row) => row.projectId === projectId && isOpen(row.status)).length,
    );
  }

  findOpen(projectId: string, invitee: InviteeKey): Promise<Invitation | null> {
    return Promise.resolve(
      this.#rows
        .all()
        .find(
          (row) => row.projectId === projectId && isOpen(row.status) && matches(row, invitee),
        ) ?? null,
    );
  }

  listForProject(projectId: string, query: ProjectInvitationsQuery): Promise<Invitation[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.projectId === projectId)
        .filter((row) => query.status === null || row.status === query.status)
        .filter((row) => query.after === null || row.id < query.after)
        .sort(newestFirst)
        .slice(0, query.limit + 1),
    );
  }

  listPendingForUser(userId: string): Promise<Invitation[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.inviteeUserId === userId && row.status === 'pending')
        .sort(newestFirst),
    );
  }

  listForEmail(email: string): Promise<Invitation[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.inviteeEmail?.toLowerCase() === email)
        .sort(newestFirst),
    );
  }

  deleteForEmail(email: string): Promise<number> {
    const theirs = this.#rows.all().filter((row) => row.inviteeEmail?.toLowerCase() === email);
    for (const { id } of theirs) this.#rows.delete(id);
    return Promise.resolve(theirs.length);
  }

  expireDue(now: Date, limit: number): Promise<Invitation[]> {
    if (!this.#uow.isActive()) return Promise.reject(new UnitOfWorkRequiredError('expireDue'));
    const due = this.#rows
      .all()
      .filter((row) => isOpen(row.status) && row.expiresAt.getTime() <= now.getTime())
      .sort(
        (a, b) =>
          a.expiresAt.getTime() - b.expiresAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
      .slice(0, limit)
      .map((row): Invitation => ({ ...row, status: 'expired', updatedAt: now }));
    for (const row of due) this.#rows.update(row);
    return Promise.resolve(due);
  }

  purgeClosedBefore(before: Date): Promise<number> {
    const closed = this.#rows
      .all()
      .filter((row) => !isOpen(row.status) && row.updatedAt.getTime() < before.getTime());
    for (const row of closed) this.#rows.delete(row.id);
    return Promise.resolve(closed.length);
  }

  /** Another open invitation of the same project for the same invitee: the unique indexes. */
  #clashes(invitation: Invitation): boolean {
    if (!isOpen(invitation.status)) return false;
    return this.#rows
      .all()
      .some(
        (row) =>
          row.id !== invitation.id &&
          row.projectId === invitation.projectId &&
          isOpen(row.status) &&
          ((invitation.inviteeUserId !== null && row.inviteeUserId === invitation.inviteeUserId) ||
            (invitation.inviteeEmail !== null && row.inviteeEmail === invitation.inviteeEmail)),
      );
  }
}
