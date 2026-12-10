import { and, desc, eq, lt, lte, or } from 'drizzle-orm';
import type { DataExport } from '../../domain/data-exports.js';
import type { PrivacyRequest } from '../../domain/privacy-requests.js';
import type { DataExportRepository } from '../../repositories/data-exports.js';
import type { PrivacyRequestRepository } from '../../repositories/privacy-requests.js';
import { dataExports, privacyRequests } from './schema/privacy.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

/** Every column but the archive, which only a download reads. */
const EXPORT_COLUMNS = {
  id: dataExports.id,
  userId: dataExports.userId,
  status: dataExports.status,
  bytes: dataExports.bytes,
  createdAt: dataExports.createdAt,
  readyAt: dataExports.readyAt,
  expiresAt: dataExports.expiresAt,
};

/** Exports of people's own data (#58) in Postgres. */
export class PostgresDataExportRepository implements DataExportRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(dataExport: DataExport): Promise<void> {
    await this.#uow
      .transaction('DataExportRepository.insert')
      .insert(dataExports)
      .values(dataExport);
  }

  async get(userId: string, id: string): Promise<DataExport | null> {
    const [row] = await this.#uow
      .executor()
      .select(EXPORT_COLUMNS)
      .from(dataExports)
      .where(and(eq(dataExports.id, id), eq(dataExports.userId, userId)));
    return row ?? null;
  }

  async getById(id: string): Promise<DataExport | null> {
    const [row] = await this.#uow
      .executor()
      .select(EXPORT_COLUMNS)
      .from(dataExports)
      .where(eq(dataExports.id, id));
    return row ?? null;
  }

  listOf(userId: string): Promise<DataExport[]> {
    return this.#uow
      .executor()
      .select(EXPORT_COLUMNS)
      .from(dataExports)
      .where(eq(dataExports.userId, userId))
      .orderBy(desc(dataExports.createdAt), desc(dataExports.id));
  }

  async saveArchive(dataExport: DataExport, archive: string): Promise<boolean> {
    const { status, bytes, readyAt, expiresAt } = dataExport;
    const saved = await this.#uow
      .executor()
      .update(dataExports)
      .set({ status, bytes, readyAt, expiresAt, archive })
      .where(and(eq(dataExports.id, dataExport.id), eq(dataExports.status, 'pending')));
    return (saved.rowCount ?? 0) > 0;
  }

  async archive(id: string): Promise<string | null> {
    const [row] = await this.#uow
      .executor()
      .select({ archive: dataExports.archive })
      .from(dataExports)
      .where(eq(dataExports.id, id));
    return row?.archive ?? null;
  }

  async deleteOf(userId: string): Promise<number> {
    const deleted = await this.#uow
      .executor()
      .delete(dataExports)
      .where(eq(dataExports.userId, userId));
    return deleted.rowCount ?? 0;
  }

  async purge(now: Date, staleBefore: Date): Promise<number> {
    const purged = await this.#uow
      .executor()
      .delete(dataExports)
      .where(
        or(
          and(eq(dataExports.status, 'ready'), lte(dataExports.expiresAt, now)),
          and(eq(dataExports.status, 'pending'), lt(dataExports.createdAt, staleBefore)),
        ),
      );
    return purged.rowCount ?? 0;
  }
}

/** Requests from people with no account (#58) in Postgres. */
export class PostgresPrivacyRequestRepository implements PrivacyRequestRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(request: PrivacyRequest): Promise<void> {
    await this.#uow
      .transaction('PrivacyRequestRepository.insert')
      .insert(privacyRequests)
      .values(request);
  }

  async byTokenHash(
    hash: string,
    options: { readonly forUpdate?: boolean } = {},
  ): Promise<PrivacyRequest | null> {
    const query = this.#uow
      .executor()
      .select()
      .from(privacyRequests)
      .where(eq(privacyRequests.tokenHash, hash));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ?? null;
  }

  async update(request: PrivacyRequest): Promise<void> {
    const { status, email, doneAt } = request;
    await this.#uow
      .transaction('PrivacyRequestRepository.update')
      .update(privacyRequests)
      .set({ status, email, doneAt })
      .where(eq(privacyRequests.id, request.id));
  }

  async purge(now: Date, doneBefore: Date): Promise<number> {
    const purged = await this.#uow
      .executor()
      .delete(privacyRequests)
      .where(
        or(
          and(eq(privacyRequests.status, 'pending'), lte(privacyRequests.expiresAt, now)),
          and(eq(privacyRequests.status, 'done'), lt(privacyRequests.createdAt, doneBefore)),
        ),
      );
    return purged.rowCount ?? 0;
  }
}
