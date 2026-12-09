import type { Brief } from '../domain/briefs.js';
import { NotFound } from '../domain/errors.js';
import type { TimePosition } from '../domain/pagination.js';

export function briefNotFound(): NotFound {
  return new NotFound('brief_not_found', 'Brief not found.');
}

export interface BriefQuery {
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** A project the daily brief may be due for. */
export interface DailyBriefCandidate {
  readonly projectId: string;
  readonly timezone: string;
  /** The day of its newest daily brief; null before its first. */
  readonly lastDailyDay: string | null;
}

/**
 * Briefs (#31), going with their project. Kept as written: a brief never changes, except to
 * record the message it was posted as.
 */
export interface BriefRepository {
  /**
   * Keeps a brief, unless the project already has a daily brief for its day or a brief with its
   * id: then it keeps nothing and returns false, as the brief was written already.
   */
  insert(brief: Brief): Promise<boolean>;
  /**
   * Records the message a brief was posted as.
   * @throws NotFound `brief_not_found`
   */
  setMessage(projectId: string, id: string, messageId: string): Promise<void>;
  get(projectId: string, id: string): Promise<Brief | null>;
  /** The project's daily brief for `day`, if it was written. */
  findDaily(projectId: string, day: string): Promise<Brief | null>;
  /** The project's newest brief of either kind, posted or quiet. */
  latest(projectId: string): Promise<Brief | null>;
  /**
   * The project's briefs, newest first (ties by id, highest first), from just before `before`,
   * up to `limit + 1`.
   */
  list(projectId: string, query: BriefQuery): Promise<Brief[]>;
  /** Every forming or active project, with its time zone and its newest daily brief's day. */
  listDailyCandidates(): Promise<DailyBriefCandidate[]>;
}

/** Newest first; ties by id, highest first, as Postgres orders them. */
export function newestBriefsFirst(a: Brief, b: Brief): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}
