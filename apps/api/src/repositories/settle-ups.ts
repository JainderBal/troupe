import type { TimePosition } from '../domain/pagination.js';
import type { SettleUp, SettleUpStatus } from '../domain/settle-ups.js';

export interface SettleUpQuery {
  /** Only those of this source; null for every source. */
  readonly sourceKey: string | null;
  readonly status: SettleUpStatus | null;
  /** Only those declared before this one; null from the newest. */
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** A project whose agreement in force settles up a source (#100), so its receivers are reminded. */
export interface ReminderCandidate {
  readonly projectId: string;
  readonly timezone: string;
}

/** A source's month its receiver was reminded to declare, once. */
export interface SettleUpReminder {
  readonly projectId: string;
  readonly sourceKey: string;
  /** `YYYY-MM`. */
  readonly month: string;
  /** The receiver reminded. */
  readonly userId: string;
  readonly remindedAt: Date;
}

/** Settle-ups (#100): what receivers of settled-up sources declare and pay in. */
export interface SettleUpRepository {
  /** The settle-up; null when there is none by that id. With `forUpdate`, locks it. */
  get(settleUpId: string, options?: { readonly forUpdate?: boolean }): Promise<SettleUp | null>;
  /** A page of the project's, newest first: up to `limit + 1`, so the caller knows of a next. */
  list(projectId: string, query: SettleUpQuery): Promise<SettleUp[]>;
  /** Every one of the project's, oldest first: for the money page. */
  ofProject(projectId: string): Promise<SettleUp[]>;
  /** Every one the person declared, in every project, oldest first (#58). */
  declaredBy(userId: string): Promise<SettleUp[]>;
  /** The project's declarations of one source for one month, cancelled ones included. */
  ofMonth(projectId: string, sourceKey: string, month: string): Promise<SettleUp[]>;
  /** Keeps a new declaration. Only in a unit of work. */
  insert(settleUp: SettleUp): Promise<void>;
  /** Saves its status, its Checkout and its payment. Only in a unit of work. */
  update(settleUp: SettleUp): Promise<void>;
  /**
   * Projects not cancelled whose agreement in force settles up at least one source: those whose
   * receivers may be due a reminder.
   */
  reminderCandidates(): Promise<ReminderCandidate[]>;
  /**
   * Notes that a source's month was reminded, once: false when it was already. Only in a unit of
   * work.
   */
  remind(reminder: SettleUpReminder): Promise<boolean>;
  /** For the ops status (#59): the settle-ups declared before `before` and still not paid in. */
  countDeclaredBefore(before: Date): Promise<number>;
}
