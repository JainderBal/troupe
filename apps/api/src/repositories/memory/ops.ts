import type { ChecklistItem, OpsDetails } from '../../domain/ops.js';
import { nextVersion } from '../../domain/versioning.js';
import { byTaskAndRank, checklistItemNotFound, type OpsRepository } from '../ops.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** A task's details, keyed by the task's id as in Postgres. */
interface DetailsRow {
  readonly id: string;
  readonly projectId: string;
  readonly details: OpsDetails;
}

export class MemoryOpsRepository implements OpsRepository {
  readonly #details: MemoryTable<DetailsRow>;
  readonly #items: MemoryTable<ChecklistItem>;

  constructor(store: MemoryStore) {
    this.#details = new MemoryTable(store, 'ops_details');
    this.#items = new MemoryTable(store, 'checklist_items');
  }

  getDetails(projectId: string, taskId: string): Promise<OpsDetails | null> {
    const row = this.#details.get(taskId);
    return Promise.resolve(row?.projectId === projectId ? row.details : null);
  }

  saveDetails(details: OpsDetails): Promise<void> {
    const row: DetailsRow = { id: details.taskId, projectId: details.projectId, details };
    if (!this.#details.update(row)) this.#details.insert(row);
    return Promise.resolve();
  }

  listItems(projectId: string, taskId: string): Promise<ChecklistItem[]> {
    return Promise.resolve(
      this.#items
        .all()
        .filter((item) => item.projectId === projectId && item.taskId === taskId)
        .sort(byTaskAndRank),
    );
  }

  insertItem(item: ChecklistItem): Promise<void> {
    this.#items.insert(item);
    return Promise.resolve();
  }

  updateItem(item: ChecklistItem): Promise<void> {
    if (!this.#holds(item.projectId, item.taskId, item.id)) {
      return Promise.reject(checklistItemNotFound());
    }
    this.#items.update(item);
    return Promise.resolve();
  }

  deleteItem(projectId: string, taskId: string, id: string): Promise<void> {
    if (!this.#holds(projectId, taskId, id)) return Promise.reject(checklistItemNotFound());
    this.#items.delete(id);
    return Promise.resolve();
  }

  unassignItems(projectId: string, userId: string, at: Date): Promise<ChecklistItem[]> {
    const unassigned = this.#items
      .all()
      .filter((item) => item.projectId === projectId && item.assigneeId === userId)
      .map((item) => ({
        ...item,
        assigneeId: null,
        updatedAt: at,
        version: nextVersion(item.version),
      }));
    for (const item of unassigned) this.#items.update(item);
    return Promise.resolve(unassigned.sort(byTaskAndRank));
  }

  #holds(projectId: string, taskId: string, id: string): boolean {
    const stored = this.#items.get(id);
    return stored?.projectId === projectId && stored.taskId === taskId;
  }
}
