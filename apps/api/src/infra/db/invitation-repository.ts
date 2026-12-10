import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  lt,
  lte,
  notInArray,
  type SQL,
  sql,
} from 'drizzle-orm';
import { NotFound } from '../../domain/errors.js';
import { type Invitation, OPEN_INVITATION_STATUSES } from '../../domain/invitations.js';
import {
  invitationExists,
  type InvitationRepository,
  type InviteeKey,
  type ProjectInvitationsQuery,
} from '../../repositories/invitations.js';
import { SQLSTATE, sqlStateOf } from './errors.js';
import { invitations } from './schema/invitations.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

const open = inArray(invitations.status, [...OPEN_INVITATION_STATUSES]);

/** A unique violation here is always an open invitation for the same invitee. */
function rethrow(error: unknown): never {
  if (sqlStateOf(error) === SQLSTATE.uniqueViolation) throw invitationExists();
  throw error;
}

export class PostgresInvitationRepository implements InvitationRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(invitation: Invitation): Promise<void> {
    try {
      await this.#uow.executor().insert(invitations).values(invitation);
    } catch (error) {
      rethrow(error);
    }
  }

  async get(id: string): Promise<Invitation | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(invitations)
      .where(eq(invitations.id, id));
    return row ?? null;
  }

  async getByTokenHash(tokenHash: string): Promise<Invitation | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(invitations)
      .where(eq(invitations.tokenHash, tokenHash));
    return row ?? null;
  }

  async update(invitation: Invitation): Promise<void> {
    const { id, ...changes } = invitation;
    let updated: { id: string }[];
    try {
      updated = await this.#uow
        .executor()
        .update(invitations)
        .set(changes)
        .where(eq(invitations.id, id))
        .returning({ id: invitations.id });
    } catch (error) {
      rethrow(error);
    }
    if (updated.length === 0) throw new NotFound('invitation_not_found', 'Invitation not found.');
  }

  async countOpen(projectId: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ open: count() })
      .from(invitations)
      .where(and(eq(invitations.projectId, projectId), open));
    return row?.open ?? 0;
  }

  async findOpen(projectId: string, invitee: InviteeKey): Promise<Invitation | null> {
    const who =
      'userId' in invitee
        ? eq(invitations.inviteeUserId, invitee.userId)
        : eq(invitations.inviteeEmail, invitee.email);
    const [row] = await this.#uow
      .executor()
      .select()
      .from(invitations)
      .where(and(eq(invitations.projectId, projectId), open, who));
    return row ?? null;
  }

  async listForProject(projectId: string, query: ProjectInvitationsQuery): Promise<Invitation[]> {
    const conditions: SQL[] = [eq(invitations.projectId, projectId)];
    if (query.status !== null) conditions.push(eq(invitations.status, query.status));
    if (query.after !== null) conditions.push(lt(invitations.id, query.after));
    return this.#uow
      .executor()
      .select()
      .from(invitations)
      .where(and(...conditions))
      .orderBy(desc(invitations.id))
      .limit(query.limit + 1);
  }

  async listPendingForUser(userId: string): Promise<Invitation[]> {
    return this.#uow
      .executor()
      .select()
      .from(invitations)
      .where(and(eq(invitations.inviteeUserId, userId), eq(invitations.status, 'pending')))
      .orderBy(desc(invitations.id));
  }

  async listForEmail(email: string): Promise<Invitation[]> {
    return this.#uow
      .executor()
      .select()
      .from(invitations)
      .where(sql`lower(${invitations.inviteeEmail}) = ${email}`)
      .orderBy(desc(invitations.id));
  }

  async deleteForEmail(email: string): Promise<number> {
    const deleted = await this.#uow
      .executor()
      .delete(invitations)
      .where(sql`lower(${invitations.inviteeEmail}) = ${email}`);
    return deleted.rowCount ?? 0;
  }

  async expireDue(now: Date, limit: number): Promise<Invitation[]> {
    const db = this.#uow.transaction('InvitationRepository.expireDue');
    // Lock the due rows (skipping any another sweep holds), then expire exactly those.
    const due = await db
      .select({ id: invitations.id })
      .from(invitations)
      .where(and(open, lte(invitations.expiresAt, now)))
      .orderBy(asc(invitations.expiresAt), asc(invitations.id))
      .limit(limit)
      .for('update', { skipLocked: true });
    if (due.length === 0) return [];
    const expired = await db
      .update(invitations)
      .set({ status: 'expired', updatedAt: now })
      .where(
        inArray(
          invitations.id,
          due.map(({ id }) => id),
        ),
      )
      .returning();
    // `returning` keeps no order: hand them back in the order they were chosen.
    return expired.sort(soonestExpiry);
  }

  async purgeClosedBefore(before: Date): Promise<number> {
    const purged = await this.#uow
      .executor()
      .delete(invitations)
      .where(
        and(
          notInArray(invitations.status, [...OPEN_INVITATION_STATUSES]),
          lt(invitations.updatedAt, before),
        ),
      );
    return purged.rowCount ?? 0;
  }
}

/** Soonest expiry first; ties by id. */
function soonestExpiry(a: Invitation, b: Invitation): number {
  return a.expiresAt.getTime() - b.expiresAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
