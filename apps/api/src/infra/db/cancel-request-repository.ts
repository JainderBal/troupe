import { and, asc, desc, eq, type SQL } from 'drizzle-orm';
import type { CancelRequest, ShipByWarning } from '../../domain/cancel-requests.js';
import {
  type CancelRequestRepository,
  cancelRequestOpen,
  type SentWarning,
  type ShipByWarningRepository,
} from '../../repositories/cancel-requests.js';
import { constraintOf, SQLSTATE, sqlStateOf } from './errors.js';
import { cancelApprovals, cancelRequests, shipByWarnings } from './schema/cancel-requests.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type RequestRow = typeof cancelRequests.$inferSelect;

/** Cancel requests and their approvals in Postgres. */
export class PostgresCancelRequestRepository implements CancelRequestRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(request: CancelRequest): Promise<void> {
    const { approvals: _approvals, ...row } = request;
    const tx = this.#uow.transaction('CancelRequestRepository.insert');
    try {
      await tx.insert(cancelRequests).values(row);
    } catch (error) {
      if (
        sqlStateOf(error) === SQLSTATE.uniqueViolation &&
        constraintOf(error) === 'cancel_requests_open_key'
      ) {
        throw cancelRequestOpen();
      }
      throw error;
    }
    await this.#approve(request);
  }

  async update(request: CancelRequest): Promise<void> {
    const { id, approvals: _approvals, ...changes } = request;
    const updated = await this.#uow
      .transaction('CancelRequestRepository.update')
      .update(cancelRequests)
      .set(changes)
      .where(eq(cancelRequests.id, id))
      .returning({ id: cancelRequests.id });
    if (updated.length === 0) throw new Error(`Cancel request ${id} is not stored.`);
    await this.#approve(request);
  }

  /** Adds the request's approvals that aren't kept yet. */
  async #approve(request: CancelRequest): Promise<void> {
    if (request.approvals.length === 0) return;
    await this.#uow
      .executor()
      .insert(cancelApprovals)
      .values(
        request.approvals.map(({ userId, at }) => ({
          requestId: request.id,
          userId,
          approvedAt: at,
        })),
      )
      .onConflictDoNothing();
  }

  async get(
    projectId: string,
    requestId: string,
    options: { forUpdate?: boolean } = {},
  ): Promise<CancelRequest | null> {
    return this.#one(
      and(eq(cancelRequests.projectId, projectId), eq(cancelRequests.id, requestId)),
      options,
    );
  }

  async open(
    projectId: string,
    options: { forUpdate?: boolean } = {},
  ): Promise<CancelRequest | null> {
    return this.#one(
      and(eq(cancelRequests.projectId, projectId), eq(cancelRequests.status, 'open')),
      options,
    );
  }

  async latest(projectId: string): Promise<CancelRequest | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(cancelRequests)
      .where(eq(cancelRequests.projectId, projectId))
      .orderBy(desc(cancelRequests.createdAt), desc(cancelRequests.id))
      .limit(1);
    return row === undefined ? null : this.#withApprovals(row);
  }

  async #one(
    where: SQL | undefined,
    options: { forUpdate?: boolean },
  ): Promise<CancelRequest | null> {
    const query = this.#uow.executor().select().from(cancelRequests).where(where);
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row === undefined ? null : this.#withApprovals(row);
  }

  async #withApprovals(row: RequestRow): Promise<CancelRequest> {
    const approvals = await this.#uow
      .executor()
      .select({ userId: cancelApprovals.userId, at: cancelApprovals.approvedAt })
      .from(cancelApprovals)
      .where(eq(cancelApprovals.requestId, row.id))
      .orderBy(asc(cancelApprovals.approvedAt), asc(cancelApprovals.userId));
    return { ...row, approvals };
  }
}

/** The 90-day rule's warnings in Postgres. */
export class PostgresShipByWarningRepository implements ShipByWarningRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async record(
    projectId: string,
    shipBy: string,
    warning: SentWarning,
    at: Date,
  ): Promise<boolean> {
    const inserted = await this.#uow
      .transaction('ShipByWarningRepository.record')
      .insert(shipByWarnings)
      .values({ projectId, shipBy, days: warning.days, sentOn: warning.sentOn, sentAt: at })
      .onConflictDoNothing()
      .returning({ days: shipByWarnings.days });
    return inserted.length > 0;
  }

  async sent(projectId: string, shipBy: string): Promise<SentWarning[]> {
    const rows = await this.#uow
      .executor()
      .select({ days: shipByWarnings.days, sentOn: shipByWarnings.sentOn })
      .from(shipByWarnings)
      .where(and(eq(shipByWarnings.projectId, projectId), eq(shipByWarnings.shipBy, shipBy)))
      .orderBy(desc(shipByWarnings.days));
    return rows.map(({ days, sentOn }) => ({ days: days as ShipByWarning, sentOn }));
  }
}
