import { and, asc, eq, sql } from 'drizzle-orm';
import type { ChecklistItem, OpsDetails } from '../../domain/ops.js';
import {
  byTaskAndRank,
  checklistItemNotFound,
  type OpsRepository,
} from '../../repositories/ops.js';
import { checklistItems, opsDetails } from './schema/ops.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type DetailsRow = typeof opsDetails.$inferSelect;

/** The columns a change of details writes: everything but the task and project. */
function columnsOf(details: OpsDetails) {
  return {
    category: details.category,
    vendorName: details.vendor?.name ?? null,
    vendorEmail: details.vendor?.email ?? null,
    vendorPhone: details.vendor?.phone ?? null,
    vendorUrl: details.vendor?.url ?? null,
    budgetNote: details.budgetNote,
    updatedBy: details.updatedBy,
    updatedAt: details.updatedAt,
  };
}

function detailsOf(row: DetailsRow): OpsDetails {
  const { vendorName, vendorEmail, vendorPhone, vendorUrl } = row;
  const noVendor =
    vendorName === null && vendorEmail === null && vendorPhone === null && vendorUrl === null;
  return {
    taskId: row.taskId,
    projectId: row.projectId,
    category: row.category,
    vendor: noVendor
      ? null
      : { name: vendorName, email: vendorEmail, phone: vendorPhone, url: vendorUrl },
    budgetNote: row.budgetNote,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt,
  };
}

export class PostgresOpsRepository implements OpsRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async getDetails(projectId: string, taskId: string): Promise<OpsDetails | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(opsDetails)
      .where(and(eq(opsDetails.projectId, projectId), eq(opsDetails.taskId, taskId)));
    return row === undefined ? null : detailsOf(row);
  }

  async saveDetails(details: OpsDetails): Promise<void> {
    const columns = columnsOf(details);
    await this.#uow
      .executor()
      .insert(opsDetails)
      .values({ taskId: details.taskId, projectId: details.projectId, ...columns })
      .onConflictDoUpdate({ target: opsDetails.taskId, set: columns });
  }

  listItems(projectId: string, taskId: string): Promise<ChecklistItem[]> {
    return this.#uow
      .executor()
      .select()
      .from(checklistItems)
      .where(and(eq(checklistItems.projectId, projectId), eq(checklistItems.taskId, taskId)))
      .orderBy(asc(checklistItems.rank), asc(checklistItems.id));
  }

  async insertItem(item: ChecklistItem): Promise<void> {
    await this.#uow.executor().insert(checklistItems).values(item);
  }

  async updateItem(item: ChecklistItem): Promise<void> {
    const { id, projectId, taskId, ...changes } = item;
    const updated = await this.#uow
      .executor()
      .update(checklistItems)
      .set(changes)
      .where(this.#item(projectId, taskId, id))
      .returning({ id: checklistItems.id });
    if (updated.length === 0) throw checklistItemNotFound();
  }

  async deleteItem(projectId: string, taskId: string, id: string): Promise<void> {
    const deleted = await this.#uow
      .executor()
      .delete(checklistItems)
      .where(this.#item(projectId, taskId, id))
      .returning({ id: checklistItems.id });
    if (deleted.length === 0) throw checklistItemNotFound();
  }

  async unassignItems(projectId: string, userId: string, at: Date): Promise<ChecklistItem[]> {
    const rows = await this.#uow
      .executor()
      .update(checklistItems)
      .set({ assigneeId: null, updatedAt: at, version: sql`${checklistItems.version} + 1` })
      .where(and(eq(checklistItems.projectId, projectId), eq(checklistItems.assigneeId, userId)))
      .returning();
    return rows.sort(byTaskAndRank);
  }

  #item(projectId: string, taskId: string, id: string) {
    return and(
      eq(checklistItems.id, id),
      eq(checklistItems.projectId, projectId),
      eq(checklistItems.taskId, taskId),
    );
  }
}
