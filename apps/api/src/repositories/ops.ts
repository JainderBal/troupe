import { NotFound } from '../domain/errors.js';
import type { ChecklistItem, OpsDetails } from '../domain/ops.js';

export function checklistItemNotFound(): NotFound {
  return new NotFound('checklist_item_not_found', 'Checklist item not found.');
}

/**
 * Ops tasks' details and checklists (#20), each going with its task. A checklist is short (at
 * most `MAX_CHECKLIST_ITEMS`), so it is always read whole; its ranks never collide, since every
 * change runs under the project's row lock.
 */
export interface OpsRepository {
  /** A task's ops details, or null while nobody has set them. */
  getDetails(projectId: string, taskId: string): Promise<OpsDetails | null>;
  /** Sets a task's ops details, replacing any it had. */
  saveDetails(details: OpsDetails): Promise<void>;
  /** A task's checklist in order: by rank, then id, byte by byte. */
  listItems(projectId: string, taskId: string): Promise<ChecklistItem[]>;
  insertItem(item: ChecklistItem): Promise<void>;
  /** @throws NotFound `checklist_item_not_found` */
  updateItem(item: ChecklistItem): Promise<void>;
  /** @throws NotFound `checklist_item_not_found` */
  deleteItem(projectId: string, taskId: string, id: string): Promise<void>;
  /**
   * Unassigns every checklist item of `userId` in the project, as one change each (a new
   * version), and returns them as they are now: by task, then in checklist order.
   */
  unassignItems(projectId: string, userId: string, at: Date): Promise<ChecklistItem[]>;
}

/** Items by task, then in checklist order. */
export function byTaskAndRank(a: ChecklistItem, b: ChecklistItem): number {
  for (const key of ['taskId', 'rank', 'id'] as const) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  return 0;
}
