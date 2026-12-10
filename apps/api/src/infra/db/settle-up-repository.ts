import { and, asc, count, desc, eq, lt, ne, type SQL, sql } from 'drizzle-orm';
import type { SettleUp } from '../../domain/settle-ups.js';
import type {
  ReminderCandidate,
  SettleUpQuery,
  SettleUpReminder,
  SettleUpRepository,
} from '../../repositories/settle-ups.js';
import { agreementSources, agreements } from './schema/agreements.js';
import { projects } from './schema/projects.js';
import { settleUpReminders, settleUps } from './schema/settle-ups.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

/** Settle-ups (#100) in Postgres. */
export class PostgresSettleUpRepository implements SettleUpRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async get(settleUpId: string, options: { forUpdate?: boolean } = {}): Promise<SettleUp | null> {
    const query = this.#uow.executor().select().from(settleUps).where(eq(settleUps.id, settleUpId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ?? null;
  }

  async list(projectId: string, query: SettleUpQuery): Promise<SettleUp[]> {
    const conditions: SQL[] = [eq(settleUps.projectId, projectId)];
    if (query.sourceKey !== null) conditions.push(eq(settleUps.sourceKey, query.sourceKey));
    if (query.status !== null) conditions.push(eq(settleUps.status, query.status));
    if (query.before !== null) {
      conditions.push(
        sql`(${settleUps.declaredAt}, ${settleUps.id}) < (${query.before.createdAt}, ${query.before.id})`,
      );
    }
    return this.#uow
      .executor()
      .select()
      .from(settleUps)
      .where(and(...conditions))
      .orderBy(desc(settleUps.declaredAt), desc(settleUps.id))
      .limit(query.limit + 1);
  }

  async ofProject(projectId: string): Promise<SettleUp[]> {
    return this.#uow
      .executor()
      .select()
      .from(settleUps)
      .where(eq(settleUps.projectId, projectId))
      .orderBy(asc(settleUps.declaredAt), asc(settleUps.id));
  }

  async declaredBy(userId: string): Promise<SettleUp[]> {
    return this.#uow
      .executor()
      .select()
      .from(settleUps)
      .where(eq(settleUps.declaredBy, userId))
      .orderBy(asc(settleUps.declaredAt), asc(settleUps.id));
  }

  async ofMonth(projectId: string, sourceKey: string, month: string): Promise<SettleUp[]> {
    return this.#uow
      .executor()
      .select()
      .from(settleUps)
      .where(
        and(
          eq(settleUps.projectId, projectId),
          eq(settleUps.sourceKey, sourceKey),
          eq(settleUps.month, month),
        ),
      )
      .orderBy(asc(settleUps.declaredAt), asc(settleUps.id));
  }

  async insert(settleUp: SettleUp): Promise<void> {
    await this.#uow
      .transaction('SettleUpRepository.insert')
      .insert(settleUps)
      .values({ ...settleUp, links: [...settleUp.links], assetIds: [...settleUp.assetIds] });
  }

  async update(settleUp: SettleUp): Promise<void> {
    const updated = await this.#uow
      .transaction('SettleUpRepository.update')
      .update(settleUps)
      .set({
        status: settleUp.status,
        payAttempts: settleUp.payAttempts,
        checkoutSessionId: settleUp.checkoutSessionId,
        checkoutExpiresAt: settleUp.checkoutExpiresAt,
        paymentIntentId: settleUp.paymentIntentId,
        paidAt: settleUp.paidAt,
        cancelledAt: settleUp.cancelledAt,
        updatedAt: settleUp.updatedAt,
      })
      .where(eq(settleUps.id, settleUp.id))
      .returning({ id: settleUps.id });
    if (updated.length !== 1) throw new Error(`Settle-up ${settleUp.id} is not stored.`);
  }

  async reminderCandidates(): Promise<ReminderCandidate[]> {
    const db = this.#uow.executor();
    // Each project's agreement in force: its latest version.
    const current = db
      .selectDistinctOn([agreements.projectId], {
        id: agreements.id,
        projectId: agreements.projectId,
      })
      .from(agreements)
      .orderBy(agreements.projectId, desc(agreements.version))
      .as('current');
    return db
      .selectDistinct({ projectId: projects.id, timezone: projects.timezone })
      .from(current)
      .innerJoin(projects, eq(projects.id, current.projectId))
      .innerJoin(
        agreementSources,
        and(eq(agreementSources.agreementId, current.id), eq(agreementSources.kind, 'settled_up')),
      )
      .where(ne(projects.status, 'cancelled'))
      .orderBy(asc(projects.id));
  }

  async remind(reminder: SettleUpReminder): Promise<boolean> {
    const inserted = await this.#uow
      .transaction('SettleUpRepository.remind')
      .insert(settleUpReminders)
      .values(reminder)
      .onConflictDoNothing()
      .returning({ projectId: settleUpReminders.projectId });
    return inserted.length === 1;
  }

  async countDeclaredBefore(before: Date): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ count: count() })
      .from(settleUps)
      .where(and(eq(settleUps.status, 'declared'), lt(settleUps.declaredAt, before)));
    return row?.count ?? 0;
  }
}
